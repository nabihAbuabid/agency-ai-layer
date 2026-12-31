-- הלקוח מבטל בעצמו, מקישור אישי ובלי כניסה (מ2-3, חלק 2).

-- הקישור לא פג, כדי שאפשר יהיה לבטל גם מהודעה ישנה.
create table optout_links (
  customer_id uuid primary key,
  agency_id uuid not null,
  -- 122 ביטים אקראיים, כדי שאי אפשר יהיה לנחש קישור של לקוח אחר.
  token text not null unique default replace(gen_random_uuid()::text, '-', ''),
  created_at timestamptz not null default now(),
  foreign key (agency_id, customer_id) references customers (agency_id, id)
);
create index on optout_links (agency_id);
alter table optout_links enable row level security;
alter table optout_links force row level security;
create policy system_all on optout_links to aido_system using (true) with check (true);
create policy worker_agency on optout_links to aido_worker
  using (agency_id = app.agency_id()) with check (agency_id = app.agency_id());
create policy app_case on optout_links to aido_app
  using (agency_id = app.agency_id() and app.can_view_case(customer_id))
  with check (agency_id = app.agency_id() and app.can_view_case(customer_id) and app.role() <> 'platform_admin');
-- בלי הרשאה לכתוב את הכתובת או לשנות אותה, כי היא כבר אצל הלקוח.
grant select, insert (agency_id, customer_id) on optout_links to aido_app, aido_worker;
grant select, update on optout_links to aido_system;
create trigger audit after insert or update or delete on optout_links for each row execute function app.audit_row();

alter table consents
  -- הביטול נרשם מהקישור האישי. הקישור מוצג גם לעובד ששולח אותו, ולכן זו לא הוכחה שהלקוח עצמו לחץ.
  add column revoked_by_link boolean not null default false,
  -- הביטול חל אצלנו בלבד. כאן נרשם שהעובד ביטל גם בשורנס.
  add column surense_done_at timestamptz,
  add column surense_done_by uuid,
  add foreign key (agency_id, surense_done_by) references users (agency_id, id);
grant insert, update on consents to aido_system;

create or replace function app.guard_consent() returns trigger language plpgsql as $$
-- aido_system כאן הוא רק הפונקציה של הקישור האישי.
declare by_link boolean := current_user = 'aido_system';
begin
  -- בעל המסד מריץ רק מיגרציות וסקריפטים של התקנה.
  if session_user not in ('aido_app', 'aido_worker') then return new; end if;
  if tg_op = 'UPDATE' then
    if old.status = 'revoked' and session_user = 'aido_app' and not by_link and old.surense_done_at is null and new.surense_done_at is not null
       and to_jsonb(new) - 'surense_done_at' - 'surense_done_by' = to_jsonb(old) - 'surense_done_at' - 'surense_done_by' then
      new.surense_done_at := now();
      new.surense_done_by := app.user_id();
      return new;
    end if;
    if old.status = 'revoked' then
      raise exception 'a revoked consent cannot be changed, a new signature is a new row' using errcode = '42501';
    end if;
    if (new.customer_id, new.kind) is distinct from (old.customer_id, old.kind) then
      raise exception 'a consent cannot move to another customer or kind' using errcode = '42501';
    end if;
  end if;
  -- אחרת עובד היה יכול לפתוח ביטול בלי שהלקוח חתם.
  if new.status = 'signed' and session_user = 'aido_app' then
    raise exception 'a signature is recorded only by the background process' using errcode = '42501';
  end if;
  -- מי ומתי נקבעים מההקשר ולא מהבקשה.
  new.revoked_at := case when new.status = 'revoked' then now() end;
  new.revoked_by := case when new.status = 'revoked' and not by_link then app.user_id() end;
  new.revoked_by_link := new.status = 'revoked' and by_link;
  new.surense_done_at := null;
  new.surense_done_by := null;
  return new;
end $$;

-- מה שהדף הציבורי צריך, ולא יותר. בלי שם הלקוח, כי קישור יכול להגיע לאדם אחר.
create function app.optout_open(p_token text) returns table (agency_name text, messages_stopped boolean, permissions_stopped boolean)
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select a.name, app.consent_revoked(l.customer_id, 'marketing'),
    app.consent_revoked(l.customer_id, 'har_habituach') and app.consent_revoked(l.customer_id, 'maslaka') and app.consent_revoked(l.customer_id, 'policies')
  from public.optout_links l join public.agencies a on a.id = l.agency_id where l.token = p_token
$$;

-- רק עוצרת. חזרה מביטול לא אפשרית מכאן, כי גם עובד מחזיק בקישור והיה יכול לחזור בשם הלקוח.
create function app.optout_stop(p_token text, p_messages boolean, p_permissions boolean) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare l public.optout_links; k text;
begin
  -- הנעילה מונעת רישום כפול בלחיצה כפולה.
  select * into l from public.optout_links where token = p_token for update;
  if not found then return false; end if;
  perform set_config('app.agency_id', l.agency_id::text, true);
  foreach k in array case when p_permissions then array['har_habituach', 'maslaka', 'policies'] else '{}'::text[] end
                     || case when p_messages then array['marketing'] else '{}'::text[] end loop
    continue when app.consent_revoked(l.customer_id, k);
    update public.consents set status = 'revoked' where customer_id = l.customer_id and kind = k and status in ('pending', 'signed');
    insert into public.consents (agency_id, customer_id, kind, scope, wording_version, status)
    select l.agency_id, l.customer_id, k, 'ביטול לבקשת הלקוח', 'none', 'revoked' where not app.consent_revoked(l.customer_id, k);
  end loop;
  return true;
end $$;

do $$
declare f text;
begin
  foreach f in array array['optout_open(text)', 'optout_stop(text,boolean,boolean)'] loop
    execute format('alter function app.%s owner to aido_system', f);
    execute format('grant execute on function app.%s to aido_app', f);
  end loop;
end $$;
