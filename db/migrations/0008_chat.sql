-- צ'אט עם סוכן ה-AI: שיחות, הודעות, פעולות לאישור ומכסה יומית.
-- שיחה שייכת לעובד שפתח אותה. גם בעל הסוכנות לא רואה שיחות של אחרים.

create table chat_conversations (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null,
  user_id uuid not null,
  -- הלקוח שמתוך התיק שלו נפתחה השיחה, אם נפתחה מתיק.
  customer_id uuid,
  created_at timestamptz not null default now(),
  delete_after timestamptz not null default now() + interval '30 days',
  unique (agency_id, id),
  foreign key (agency_id, user_id) references users (agency_id, id),
  foreign key (agency_id, customer_id) references customers (agency_id, id)
);
create index on chat_conversations (user_id, created_at desc);
create index on chat_conversations (delete_after);

create table chat_messages (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  agency_id uuid not null,
  conversation_id uuid not null,
  author text not null check (author in ('user', 'ai')),
  body text not null check (body <> ''),
  -- הלקוחות שהנתונים שלהם נקראו כדי לענות. נשמר גם על השאלה וגם על התשובה, כדי שיוסתרו יחד.
  customer_ids uuid[] not null default '{}',
  status text not null check (status in ('pending', 'done', 'failed')),
  created_at timestamptz not null default now(),
  -- מתי נשלחה למודל לאחרונה. מתעדכן בניסיון חוזר.
  asked_at timestamptz not null default now(),
  unique (agency_id, conversation_id, id),
  check (author = 'user' or status = 'done'),
  foreign key (agency_id, conversation_id) references chat_conversations (agency_id, id) on delete cascade
);
create index on chat_messages (conversation_id, seq);
-- שאלה אחת בכל רגע לשיחה.
create unique index one_pending_question on chat_messages (conversation_id) where status = 'pending';

create table chat_actions (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null,
  conversation_id uuid not null,
  -- השאלה שבתשובה לה הוכנה הפעולה.
  message_id uuid not null,
  customer_id uuid not null,
  kind text not null check (kind in ('draft_message', 'retry_job')),
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'done', 'cancelled', 'failed')),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'pending') = (decided_at is null)),
  foreign key (agency_id, conversation_id, message_id) references chat_messages (agency_id, conversation_id, id) on delete cascade,
  foreign key (agency_id, customer_id) references customers (agency_id, id),
  foreign key (agency_id, decided_by) references users (agency_id, id)
);
create index on chat_actions (message_id);

-- נשמרת בנפרד מהשיחות, כדי שמחיקת שיחה לא תאפס את המכסה.
create table chat_usage (
  agency_id uuid not null,
  user_id uuid not null,
  day date not null,
  questions int not null,
  primary key (user_id, day),
  foreign key (agency_id, user_id) references users (agency_id, id)
);

create function app.can_chat() returns boolean language sql stable
  return coalesce(app.role() in ('owner', 'agent', 'referent'), false);
create function app.can_view_cases(p_customers uuid[]) returns boolean language sql stable
  return not exists (select from unnest(p_customers) c where not app.can_view_case(c));
grant execute on function app.can_chat(), app.can_view_cases(uuid[]) to aido_app, aido_system;

do $$
declare t text;
begin
  foreach t in array array['chat_conversations', 'chat_messages', 'chat_actions', 'chat_usage'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy system_all on %I to aido_system using (true) with check (true)', t);
    execute format('grant select on %I to aido_app', t);
    execute format('grant select, insert, update, delete on %I to aido_system', t);
  end loop;
  -- המונה היומי הוא לא נתון של לקוח ומשתנה בכל שאלה, ולכן הוא היחיד בלי טריגר יומן. השאלה עצמה נרשמת.
  foreach t in array array['chat_conversations', 'chat_messages', 'chat_actions'] loop
    execute format('create trigger audit after insert or update or delete on %I
                    for each row execute function app.audit_row()', t);
  end loop;
end $$;

-- שיחה שפג תוקפה נעלמת מיד, גם אם המחיקה עצמה עוד לא רצה.
create policy app_own on chat_conversations to aido_app
  using (agency_id = app.agency_id() and user_id = app.user_id() and app.can_chat() and delete_after > now()
         and (customer_id is null or app.can_view_case(customer_id)))
  with check (agency_id = app.agency_id() and user_id = app.user_id() and app.can_chat()
              and (customer_id is null or app.can_view_case(customer_id)));
grant insert (agency_id, user_id, customer_id), delete on chat_conversations to aido_app;

-- תת-השאילתה כפופה בעצמה לכלל של השיחות.
create policy app_own on chat_messages to aido_app
  using (agency_id = app.agency_id() and app.can_view_cases(customer_ids)
         and exists (select from chat_conversations c where c.id = conversation_id));
grant insert (agency_id, conversation_id, author, body, customer_ids, status), update (customer_ids, status, asked_at) on chat_messages to aido_app;

create policy app_own on chat_actions to aido_app
  using (agency_id = app.agency_id() and app.can_view_case(customer_id)
         and exists (select from chat_messages m where m.id = message_id));
grant insert (agency_id, conversation_id, message_id, customer_id, kind, payload), update (status) on chat_actions to aido_app;

create policy app_own on chat_usage for select to aido_app using (agency_id = app.agency_id() and user_id = app.user_id());

-- פעולה מוכרעת פעם אחת, ומי ומתי נקבעים מההקשר ולא מהבקשה.
create function app.guard_chat_action() returns trigger language plpgsql as $$
begin
  if old.status <> 'pending' or new.status = 'pending' then
    raise exception 'a chat action is decided once' using errcode = '42501';
  end if;
  new.decided_by := app.user_id();
  new.decided_at := now();
  return new;
end $$;
create trigger guard_decision before update on chat_actions for each row execute function app.guard_chat_action();

-- סופר שאלה מול המכסה היומית. מחזיר false כשהמכסה נגמרה.
create function app.chat_take_question(p_limit int) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if not app.can_chat() or p_limit < 1 then return false; end if;
  insert into public.chat_usage as u (agency_id, user_id, day, questions)
  values (app.agency_id(), app.user_id(), (now() at time zone 'Asia/Jerusalem')::date, 1)
  on conflict (user_id, day) do update set questions = u.questions + 1 where u.questions < p_limit;
  return found;
end $$;
alter function app.chat_take_question(int) owner to aido_system;

-- מחיקת שיחות שפג תוקפן, בכל הסוכנויות. לא מקבלת פרמטרים, ולכן אי אפשר למחוק דרכה שיחה בתוקף.
create function app.chat_purge() returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare c record; n int := 0;
begin
  for c in select id, agency_id from public.chat_conversations where delete_after <= now() for update skip locked loop
    -- כדי שהמחיקה תירשם ביומן של הסוכנות.
    perform set_config('app.agency_id', c.agency_id::text, true);
    delete from public.chat_conversations where id = c.id;
    n := n + 1;
  end loop;
  perform set_config('app.agency_id', '', true);
  delete from public.chat_usage where day < current_date - 30;
  return n;
end $$;
alter function app.chat_purge() owner to aido_system;
grant execute on function app.chat_take_question(int), app.chat_purge() to aido_app;
