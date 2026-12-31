-- לידים שהגיעו מקישור קבוע. הלקוח ממלא טופס ציבורי בלי כניסה, ולכן האתר כותב כאן רק דרך הפונקציות שבהמשך.

create table leads (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null,
  link_id uuid not null,
  -- נשמרים כפי שהיו ברגע המילוי, כדי ששינוי של הקישור לא ישנה מאיפה הגיעו לידים קודמים.
  source text not null,
  lead_type text,
  lead_subtype text,
  manager_id uuid not null,
  handler_id uuid,
  full_name text not null check (length(trim(full_name)) between 2 and 100),
  id_number text not null check (id_number ~ '^[0-9]{9}$'),
  birth_date date not null,
  id_issue_date date not null,
  gender text not null check (gender in ('female', 'male')),
  phone text not null check (phone ~ '^\+9725[0-9]{8}$'),
  email text not null check (length(email) <= 200),
  employer text check (length(employer) <= 100),
  notes text check (length(notes) <= 1000),
  -- איזה נוסח הלקוח אישר ומתי.
  consent_version text not null,
  consented_at timestamptz not null default now(),
  -- טביעה של מפתח שנמצא רק בדפדפן של הלקוח. בעזרתו אפשר להשלים את הטופס, ושליחה כפולה לא פותחת ליד שני.
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  unique (agency_id, id),
  check (id_issue_date >= birth_date),
  foreign key (agency_id, link_id) references marketing_links (agency_id, id),
  foreign key (agency_id, manager_id) references users (agency_id, id),
  foreign key (agency_id, handler_id) references users (agency_id, id)
);
create index on leads (agency_id, created_at desc);
create index on leads (link_id, created_at);

create table lead_family (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null,
  lead_id uuid not null,
  relation text not null check (relation in ('spouse', 'child')),
  full_name text not null check (length(trim(full_name)) between 2 and 100),
  id_number text check (id_number ~ '^[0-9]{9}$'),
  birth_date date not null,
  created_at timestamptz not null default now(),
  foreign key (agency_id, lead_id) references leads (agency_id, id)
);
create index on lead_family (lead_id);

create table lead_files (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null,
  lead_id uuid not null,
  side text not null check (side in ('front', 'back', 'appendix')),
  file_name text not null check (length(file_name) between 1 and 220),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  -- צד אחד נשלח פעם אחת, ולכן יש לכל היותר שלושה קבצים לליד.
  unique (lead_id, side),
  foreign key (agency_id, lead_id) references leads (agency_id, id)
);

do $$
declare t text;
begin
  foreach t in array array['leads', 'lead_family', 'lead_files'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy system_all on %I to aido_system using (true) with check (true)', t);
    execute format('grant select, insert, update, delete on %I to aido_system', t);
    execute format('create trigger audit after insert or update or delete on %I
                    for each row execute function app.audit_row()', t);
  end loop;
end $$;
grant select on lead_family, lead_files to aido_app;
-- האתר לא קורא את טביעת המפתח. לתהליך הרקע אין כאן כלל, כי הוא לא משתמש בלידים.
grant select (id, agency_id, link_id, source, lead_type, lead_subtype, manager_id, handler_id, full_name, id_number, birth_date, id_issue_date,
              gender, phone, email, employer, notes, consent_version, consented_at, created_at) on leads to aido_app;
-- עדכון נדרש רק כדי לנעול את השורה של הקישור.
grant select, update (updated_at) on marketing_links to aido_system;

-- בעל הסוכנות רואה כל ליד, סוכן את מה ששייך אליו או בטיפולו, ורפרנט רק את מה שבטיפולו. גבייה ומנהל מערכת לא רואים.
create policy app_read on leads for select to aido_app using (agency_id = app.agency_id() and case app.role()
  when 'owner' then true
  when 'agent' then app.user_id() in (manager_id, handler_id)
  when 'referent' then handler_id = app.user_id()
  else false end);
-- תת-השאילתה כפופה בעצמה לכלל של הלידים.
create policy app_read on lead_family for select to aido_app using (agency_id = app.agency_id() and exists (select from leads l where l.id = lead_id));
create policy app_read on lead_files for select to aido_app using (agency_id = app.agency_id() and exists (select from leads l where l.id = lead_id));

-- מה שהטופס הציבורי צריך כדי להציג את עצמו, ולא יותר. קישור מושבת וקישור שלא קיים נראים אותו דבר.
create function app.link_open(p_token text)
returns table (agency_name text, documents_step boolean, family_step boolean, employer_field boolean, notes_field boolean, auto_lead boolean)
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select a.name, l.documents_step, l.family_step, l.employer_field, l.notes_field, l.auto_lead
  from public.marketing_links l join public.agencies a on a.id = l.agency_id where l.token = p_token and l.active
$$;

-- ok, closed (הקישור לא פעיל) או busy (יותר מדי לידים בשעה מאותו קישור, כנראה תוכנה ולא אנשים).
create function app.lead_create(p_token text, p_key_hash text, p_consent text, d jsonb) returns text
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare l public.marketing_links;
begin
  -- הנעילה מסדרת שליחות במקביל, כדי שהמגבלה תיספר נכון.
  select * into l from public.marketing_links where token = p_token and active for update;
  if not found then return 'closed'; end if;
  if exists (select from public.leads where key_hash = p_key_hash) then return 'ok'; end if;
  if (select count(*) from public.leads where link_id = l.id and created_at > now() - interval '1 hour') >= 300 then return 'busy'; end if;
  perform set_config('app.agency_id', l.agency_id::text, true);
  insert into public.leads (agency_id, link_id, source, lead_type, lead_subtype, manager_id, handler_id, full_name, id_number, birth_date,
                            id_issue_date, gender, phone, email, employer, notes, consent_version, key_hash)
  values (l.agency_id, l.id, l.source, l.lead_type, l.lead_subtype, l.manager_id, l.handler_id, d ->> 'full_name', d ->> 'id_number',
          (d ->> 'birth_date')::date, (d ->> 'id_issue_date')::date, d ->> 'gender', d ->> 'phone', d ->> 'email',
          case when l.employer_field then d ->> 'employer' end, case when l.notes_field then d ->> 'notes' end, p_consent, p_key_hash);
  return 'ok';
end $$;

-- המפתח תקף לשעתיים, מספיק כדי לסיים את הטופס.
create function app.lead_by_key(p_key_hash text) returns public.leads
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select * from public.leads where key_hash = p_key_hash and created_at > now() - interval '2 hours'
$$;

create function app.lead_set_family(p_key_hash text, p_family jsonb) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare l public.leads := app.lead_by_key(p_key_hash);
begin
  if l.id is null or jsonb_array_length(p_family) > 15 or not (select family_step from public.marketing_links where id = l.link_id) then return false; end if;
  perform set_config('app.agency_id', l.agency_id::text, true);
  -- שליחה חוזרת מחליפה את הקודמת.
  delete from public.lead_family where lead_id = l.id;
  insert into public.lead_family (agency_id, lead_id, relation, full_name, id_number, birth_date)
  select l.agency_id, l.id, m ->> 'relation', m ->> 'full_name', m ->> 'id_number', (m ->> 'birth_date')::date from jsonb_array_elements(p_family) m;
  return true;
end $$;

-- מחזירה איפה לשמור את הקובץ, או כלום כשהמפתח לא תקף. הקובץ עצמו נשמר לפני שהעסקה נסגרת.
create function app.lead_add_file(p_key_hash text, p_side text, p_name text, p_sha256 text)
returns table (agency_id uuid, file_id uuid, already boolean)
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare l public.leads := app.lead_by_key(p_key_hash); new_id uuid;
begin
  if l.id is null or not (select k.documents_step from public.marketing_links k where k.id = l.link_id) then return; end if;
  perform set_config('app.agency_id', l.agency_id::text, true);
  insert into public.lead_files as f (agency_id, lead_id, side, file_name, sha256) values (l.agency_id, l.id, p_side, p_name, p_sha256)
  on conflict (lead_id, side) do nothing returning f.id into new_id;
  return query select l.agency_id, new_id, new_id is null;
end $$;

do $$
declare f text;
begin
  foreach f in array array['link_open(text)', 'lead_create(text,text,text,jsonb)', 'lead_by_key(text)', 'lead_set_family(text,jsonb)', 'lead_add_file(text,text,text,text)'] loop
    execute format('alter function app.%s owner to aido_system', f);
  end loop;
  foreach f in array array['link_open(text)', 'lead_create(text,text,text,jsonb)', 'lead_set_family(text,jsonb)', 'lead_add_file(text,text,text,text)'] loop
    execute format('grant execute on function app.%s to aido_app', f);
  end loop;
end $$;
