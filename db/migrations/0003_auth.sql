-- כניסה: הזמנה חד-פעמית, סיסמה וקוד מאפליקציית אימות, ונעילה אחרי חמישה כישלונות.
-- האתר עובד רק דרך הפונקציות כאן, ולא רואה את הטבלאות עצמן.

create table sessions (
  token_hash text primary key,
  user_id uuid not null references users (id),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index on sessions (user_id);

create table user_invites (
  user_id uuid primary key references users (id),
  token_hash text not null unique,
  totp_secret_enc text,
  expires_at timestamptz not null
);

alter table sessions enable row level security;
alter table sessions force row level security;
alter table user_invites enable row level security;
alter table user_invites force row level security;
create policy system_all on sessions to aido_system using (true) with check (true);
create policy system_all on user_invites to aido_system using (true) with check (true);
grant select, insert, update, delete on sessions, user_invites to aido_system;
grant update on users to aido_system;

create function app.auth_lookup(p_email text)
returns table (id uuid, password_hash text, totp_secret_enc text, locked boolean)
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select u.id, u.password_hash, u.totp_secret_enc, coalesce(u.locked_until > now(), false)
  from public.users u where u.email = lower(trim(p_email)) and u.status = 'active'
$$;

create function app.auth_act_as(p_user uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  perform set_config('app.user_id', p_user::text, true),
          set_config('app.agency_id', coalesce((select agency_id::text from public.users where id = p_user), ''), true);
end $$;

create function app.auth_failed(p_user uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  -- מונה מתאפס כשהוא מגיע לסף, והנעילה עצמה נשמרת בזמן.
  update public.users set
    locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' else locked_until end,
    failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end
  where id = p_user;
  perform app.auth_act_as(p_user);
  perform app.audit('login_failed', 'users', p_user::text);
end $$;

-- מחזירה false אם כבר השתמשו בקוד הזה או בקוד חדש ממנו.
create function app.auth_succeeded(p_user uuid, p_step bigint, p_token_hash text) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  update public.users set totp_last_step = p_step, failed_attempts = 0, locked_until = null
  where id = p_user and status = 'active' and totp_last_step < p_step
    and (locked_until is null or locked_until <= now());
  if not found then return false; end if;
  delete from public.sessions where user_id = p_user and expires_at < now();
  insert into public.sessions (token_hash, user_id, expires_at) values (p_token_hash, p_user, now() + interval '12 hours');
  perform app.auth_act_as(p_user);
  perform app.audit('login', 'users', p_user::text);
  return true;
end $$;

-- כניסה פגה אחרי 12 שעות, או אחרי שעה בלי פעילות.
create function app.session_user(p_token_hash text)
returns table (id uuid, agency_id uuid, agency_name text, role user_role, full_name text)
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  update public.sessions s set last_seen_at = now()
  where s.token_hash = p_token_hash and s.expires_at > now()
    and s.last_seen_at between now() - interval '1 hour' and now() - interval '1 minute';
  return query
    select u.id, u.agency_id, a.name, u.role, u.full_name
    from public.sessions s join public.users u on u.id = s.user_id left join public.agencies a on a.id = u.agency_id
    where s.token_hash = p_token_hash and s.expires_at > now()
      and s.last_seen_at > now() - interval '1 hour' and u.status = 'active';
end $$;

create function app.session_end(p_token_hash text) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare u uuid;
begin
  delete from public.sessions where token_hash = p_token_hash returning user_id into u;
  if u is not null then
    perform app.auth_act_as(u);
    perform app.audit('logout', 'users', u::text);
  end if;
end $$;

-- בעל סוכנות מזמין עובד, או מאפס לו את הכניסה. ההזמנה מבטלת כל כניסה קיימת.
create function app.invite_user(p_user uuid, p_token_hash text) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if session_user = 'aido_app' and not (app.role() = 'owner' and exists (
       select from public.users where id = p_user and agency_id = app.agency_id())) then
    raise exception 'not allowed to invite this user' using errcode = '42501';
  end if;
  update public.users set status = 'invited', password_hash = null, totp_secret_enc = null,
    failed_attempts = 0, locked_until = null where id = p_user;
  delete from public.sessions where user_id = p_user;
  insert into public.user_invites (user_id, token_hash, expires_at) values (p_user, p_token_hash, now() + interval '72 hours')
  on conflict (user_id) do update set token_hash = excluded.token_hash, expires_at = excluded.expires_at, totp_secret_enc = null;
  perform app.audit('invite', 'users', p_user::text);
end $$;

-- הסוד נשמר בפתיחה הראשונה של הקישור, כדי שרענון הדף לא יחליף את קוד ה-QR.
create function app.invite_open(p_token_hash text, p_totp_secret_enc text)
returns table (email text, full_name text, totp_secret_enc text)
language sql security definer set search_path = pg_catalog, public, pg_temp as $$
  update public.user_invites i set totp_secret_enc = coalesce(i.totp_secret_enc, p_totp_secret_enc)
  from public.users u
  where i.token_hash = p_token_hash and i.expires_at > now() and u.id = i.user_id and u.status = 'invited'
  returning u.email, u.full_name, i.totp_secret_enc
$$;

create function app.invite_accept(p_token_hash text, p_password_hash text, p_step bigint) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare i public.user_invites;
begin
  delete from public.user_invites where token_hash = p_token_hash and expires_at > now() and totp_secret_enc is not null
  returning * into i;
  if not found then return false; end if;
  perform app.auth_act_as(i.user_id);
  update public.users set status = 'active', password_hash = p_password_hash, totp_secret_enc = i.totp_secret_enc,
    totp_last_step = p_step where id = i.user_id and status = 'invited';
  return found;
end $$;

do $$
declare f text;
begin
  foreach f in array array['auth_lookup(text)','auth_failed(uuid)','auth_succeeded(uuid,bigint,text)','session_user(text)',
                           'session_end(text)','invite_user(uuid,text)','invite_open(text,text)','invite_accept(text,text,bigint)'] loop
    execute format('alter function app.%s owner to aido_system', f);
    execute format('grant execute on function app.%s to aido_app', f);
  end loop;
end $$;
alter function app.auth_act_as(uuid) owner to aido_system;
