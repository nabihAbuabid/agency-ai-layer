-- קוד במייל במקום אפליקציית אימות: בהצטרפות קובעים טלפון ומאמתים את המייל, וכל כניסה דורשת קוד חדש.
--
-- למי שכבר הצטרף אין טלפון רשום, ולכן הוא חוזר למצב "ממתין להצטרפות" וצריך קישור חדש.

update users set status = 'invited' where status = 'active';
delete from sessions;
delete from user_invites;

-- האילוץ הישן על סוד האימות נמחק יחד עם העמודה.
alter table users
  drop column totp_secret_enc,
  drop column totp_last_step,
  add column phone text check (phone ~ '^\+9725[0-9]{8}$'),
  add column code_count int not null default 0,
  add column code_window_at timestamptz,
  add constraint users_active_check check (status <> 'active' or (password_hash is not null and phone is not null));
update users set password_hash = null, failed_attempts = 0, locked_until = null;

alter table user_invites
  drop column totp_secret_enc,
  add column phone text check (phone ~ '^\+9725[0-9]{8}$'),
  add column password_hash text,
  add column code_hash text,
  add column code_expires_at timestamptz,
  add column code_attempts int not null default 0;

-- כניסה שעברה את הסיסמה ומחכה לקוד. אחת לכל עובד: כניסה חדשה מבטלת את הקודמת.
create table login_codes (
  user_id uuid primary key references users (id),
  token_hash text not null unique,
  code_hash text not null,
  code_expires_at timestamptz not null,
  expires_at timestamptz not null
);
alter table login_codes enable row level security;
alter table login_codes force row level security;
create policy system_all on login_codes to aido_system using (true) with check (true);
grant select, insert, update, delete on login_codes to aido_system;

drop function app.auth_lookup(text);
drop function app.auth_succeeded(uuid, bigint, text);
drop function app.invite_open(text, text);
drop function app.invite_accept(text, text, bigint);

create function app.auth_lookup(p_email text)
returns table (id uuid, email text, password_hash text, phone text, locked boolean)
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select u.id, u.email, u.password_hash, u.phone, coalesce(u.locked_until > now(), false)
  from public.users u where u.email = lower(trim(p_email)) and u.status = 'active'
$$;

-- עד חמישה קודים בשעה לעובד, כדי שאי אפשר יהיה להציף תיבת מייל או לנחש קודים בלי סוף. נעילת השורה מסדרת בקשות מקבילות.
create function app.code_allow(p_user uuid) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  update public.users set
    code_count = case when code_window_at > now() - interval '1 hour' then code_count + 1 else 1 end,
    code_window_at = case when code_window_at > now() - interval '1 hour' then code_window_at else now() end
  where id = p_user and not coalesce(code_window_at > now() - interval '1 hour' and code_count >= 5, false);
  if not found then return false; end if;
  perform app.auth_act_as(p_user);
  perform app.audit('login_code', 'users', p_user::text);
  return true;
end $$;

-- נקראת רק אחרי שהסיסמה והטלפון נבדקו. מחזירה false אם נשלחו יותר מדי קודים.
create function app.login_start(p_user uuid, p_token_hash text, p_code_hash text) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if not app.code_allow(p_user) then return false; end if;
  insert into public.login_codes (user_id, token_hash, code_hash, code_expires_at, expires_at)
  values (p_user, p_token_hash, p_code_hash, now() + interval '5 minutes', now() + interval '15 minutes')
  on conflict (user_id) do update set token_hash = excluded.token_hash, code_hash = excluded.code_hash,
    code_expires_at = excluded.code_expires_at, expires_at = excluded.expires_at;
  return true;
end $$;

create function app.login_email(p_token_hash text) returns text
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select u.email from public.login_codes c join public.users u on u.id = c.user_id
  where c.token_hash = p_token_hash and c.expires_at > now() and u.status = 'active'
$$;

create function app.login_resend(p_token_hash text, p_code_hash text) returns text
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare u uuid;
begin
  select c.user_id into u from public.login_codes c join public.users x on x.id = c.user_id
  where c.token_hash = p_token_hash and c.expires_at > now() and x.status = 'active'
    and (x.locked_until is null or x.locked_until <= now());
  if u is null then return 'expired'; end if;
  if not app.code_allow(u) then return 'limit'; end if;
  update public.login_codes set code_hash = p_code_hash, code_expires_at = now() + interval '5 minutes'
  where token_hash = p_token_hash;
  return case when found then 'ok' else 'expired' end;
end $$;

-- כל הבדיקה כאן, תחת נעילה, כדי שקוד לא יעבוד פעמיים וניסיונות מקבילים ייספרו כולם.
create function app.login_verify(p_token_hash text, p_code_hash text, p_session_hash text) returns text
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare u uuid; c public.login_codes;
begin
  select user_id into u from public.login_codes where token_hash = p_token_hash;
  perform from public.users where id = u and status = 'active' and (locked_until is null or locked_until <= now()) for update;
  if not found then return 'expired'; end if;
  select * into c from public.login_codes where token_hash = p_token_hash and expires_at > now();
  if not found or c.code_expires_at <= now() then return 'expired'; end if;
  if c.code_hash <> p_code_hash then
    perform app.auth_failed(u);
    return 'code';
  end if;
  delete from public.login_codes where user_id = u;
  update public.users set failed_attempts = 0, locked_until = null, code_count = 0 where id = u;
  delete from public.sessions where user_id = u and expires_at < now();
  insert into public.sessions (token_hash, user_id, expires_at) values (p_session_hash, u, now() + interval '12 hours');
  perform app.auth_act_as(u);
  perform app.audit('login', 'users', u::text);
  return 'ok';
end $$;

create or replace function app.invite_user(p_user uuid, p_token_hash text) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if session_user = 'aido_app' and not (app.role() = 'owner' and exists (
       select from public.users where id = p_user and agency_id = app.agency_id())) then
    raise exception 'not allowed to invite this user' using errcode = '42501';
  end if;
  update public.users set status = 'invited', password_hash = null, phone = null,
    failed_attempts = 0, locked_until = null where id = p_user;
  delete from public.sessions where user_id = p_user;
  delete from public.login_codes where user_id = p_user;
  delete from public.user_invites where user_id = p_user;
  insert into public.user_invites (user_id, token_hash, expires_at) values (p_user, p_token_hash, now() + interval '72 hours');
  perform app.audit('invite', 'users', p_user::text);
end $$;

-- phone מלא רק אחרי שנשלח קוד, וכך רענון הדף נשאר בשלב הקוד.
create function app.invite_open(p_token_hash text) returns table (email text, full_name text, phone text)
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select u.email, u.full_name, i.phone from public.user_invites i join public.users u on u.id = i.user_id
  where i.token_hash = p_token_hash and i.expires_at > now() and u.status = 'invited'
$$;

-- בלי טלפון וסיסמה: שליחה חוזרת למה שכבר נקבע.
create function app.invite_code(p_token_hash text, p_code_hash text, p_phone text default null, p_password_hash text default null) returns text
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare u uuid;
begin
  select i.user_id into u from public.user_invites i join public.users x on x.id = i.user_id
  where i.token_hash = p_token_hash and i.expires_at > now() and x.status = 'invited' and coalesce(p_phone, i.phone) is not null;
  if u is null then return 'expired'; end if;
  if not app.code_allow(u) then return 'limit'; end if;
  update public.user_invites set phone = coalesce(p_phone, phone), password_hash = coalesce(p_password_hash, password_hash),
    code_hash = p_code_hash, code_expires_at = now() + interval '5 minutes', code_attempts = 0
  where token_hash = p_token_hash;
  return case when found then 'ok' else 'expired' end;
end $$;

create function app.invite_accept(p_token_hash text, p_code_hash text) returns text
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare i public.user_invites;
begin
  select * into i from public.user_invites where token_hash = p_token_hash and expires_at > now() for update;
  if not found then return 'expired'; end if;
  -- אחרי חמישה ניסיונות הקוד מתבטל, וצריך לבקש חדש.
  if i.code_hash is null or i.code_expires_at <= now() or i.code_attempts >= 5 then return 'code_expired'; end if;
  if i.code_hash <> p_code_hash then
    update public.user_invites set code_attempts = code_attempts + 1 where user_id = i.user_id;
    return 'code';
  end if;
  delete from public.user_invites where user_id = i.user_id;
  perform app.auth_act_as(i.user_id);
  update public.users set status = 'active', password_hash = i.password_hash, phone = i.phone, code_count = 0
  where id = i.user_id and status = 'invited';
  return case when found then 'ok' else 'expired' end;
end $$;

do $$
declare f text;
begin
  foreach f in array array['auth_lookup(text)','login_start(uuid,text,text)','login_email(text)','login_resend(text,text)',
                           'login_verify(text,text,text)','invite_open(text)','invite_code(text,text,text,text)','invite_accept(text,text)'] loop
    execute format('alter function app.%s owner to aido_system', f);
    execute format('grant execute on function app.%s to aido_app', f);
  end loop;
end $$;
alter function app.code_allow(uuid) owner to aido_system;
