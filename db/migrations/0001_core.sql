-- תשתית: תפקידי מסד, הקשר הבקשה, ישויות והפרדה בין סוכנויות ברמת השורה.
--
-- aido_app    שרת האתר. כל שאילתה כפופה לסוכנות, למשתמש ולתפקיד שבהקשר.
-- aido_worker תהליך הרקע. כפוף לסוכנות שבהקשר, בלי תפקיד אנושי.
-- aido_system בעלים של פונקציות מוגדרות מראש שחוצות סוכנויות. אי אפשר להתחבר איתו.

do $$
begin
  if not exists (select from pg_roles where rolname = 'aido_system') then create role aido_system nologin; end if;
  if not exists (select from pg_roles where rolname = 'aido_app') then create role aido_app nologin; end if;
  if not exists (select from pg_roles where rolname = 'aido_worker') then create role aido_worker nologin; end if;
  execute format('grant aido_system to %I', current_user);
end $$;

create schema app;
grant usage on schema app to aido_app, aido_worker;
grant usage, create on schema app to aido_system;
grant usage on schema public to aido_app, aido_worker, aido_system;
-- פונקציה חדשה לא נפתחת לכולם כברירת מחדל.
alter default privileges revoke execute on functions from public;

create function app.agency_id() returns uuid language sql stable
  return nullif(current_setting('app.agency_id', true), '')::uuid;
create function app.user_id() returns uuid language sql stable
  return nullif(current_setting('app.user_id', true), '')::uuid;
create function app.role() returns text language sql stable
  return nullif(current_setting('app.role', true), '');
create function app.job_id() returns uuid language sql stable
  return nullif(current_setting('app.job_id', true), '')::uuid;
grant execute on function app.agency_id(), app.user_id(), app.role(), app.job_id()
  to aido_app, aido_worker, aido_system;

create type user_role as enum ('owner', 'agent', 'referent', 'billing', 'platform_admin');
create type user_status as enum ('invited', 'active', 'disabled');

create table agencies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name <> ''),
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid references agencies (id),
  email text not null check (email = lower(email) and email like '%_@_%'),
  full_name text not null check (full_name <> ''),
  role user_role not null,
  status user_status not null default 'invited',
  password_hash text,
  totp_secret_enc text,
  totp_last_step bigint not null default 0,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  unique (email),
  unique (agency_id, id),
  -- רק מנהל המערכת של AiDo אינו שייך לסוכנות.
  check ((role = 'platform_admin') = (agency_id is null)),
  -- אי אפשר להיות פעיל בלי סיסמה ובלי אימות דו-שלבי.
  check (status <> 'active' or (password_hash is not null and totp_secret_enc is not null))
);

-- לקוח: פרטי קשר ומצב תשלום בלבד. זה כל מה שגבייה רואה.
create table customers (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references agencies (id),
  full_name text not null check (full_name <> ''),
  phone text,
  email text,
  preferred_channel text check (preferred_channel in ('whatsapp', 'sms', 'email', 'phone')),
  payment_status text not null default 'unknown' check (payment_status in ('unknown', 'ok', 'overdue')),
  agent_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (agency_id, id),
  foreign key (agency_id, agent_id) references users (agency_id, id)
);
create index on customers (agency_id, agent_id);

create table customer_assignments (
  agency_id uuid not null,
  customer_id uuid not null,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (customer_id, user_id),
  foreign key (agency_id, customer_id) references customers (agency_id, id),
  foreign key (agency_id, user_id) references users (agency_id, id)
);

-- פרטי הזיהוי בטבלה נפרדת, כדי שהמסד עצמו יסתיר אותם מגבייה.
create table customer_identity (
  customer_id uuid primary key,
  agency_id uuid not null,
  id_number text check (id_number ~ '^[0-9]{9}$'),
  id_issue_date date,
  birth_date date,
  updated_at timestamptz not null default now(),
  unique (agency_id, id_number),
  foreign key (agency_id, customer_id) references customers (agency_id, id)
);

create table documents (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null,
  customer_id uuid not null,
  kind text not null check (kind in ('har_habituach', 'maslaka', 'policy', 'signed_consent', 'id_card', 'other')),
  file_name text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  read_status text not null default 'pending' check (read_status in ('pending', 'read', 'unclear', 'failed')),
  read_result jsonb,
  delete_after date,
  created_at timestamptz not null default now(),
  unique (agency_id, id),
  foreign key (agency_id, customer_id) references customers (agency_id, id)
);

create table consents (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null,
  customer_id uuid not null,
  kind text not null check (kind in ('maslaka', 'policies', 'har_habituach', 'marketing')),
  scope text not null,
  wording_version text not null,
  status text not null default 'pending' check (status in ('pending', 'signed', 'revoked')),
  signed_at timestamptz,
  valid_until date,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (status <> 'signed' or signed_at is not null),
  check (status <> 'revoked' or revoked_at is not null),
  foreign key (agency_id, customer_id) references customers (agency_id, id)
);

create table policies (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null,
  customer_id uuid not null,
  insurer text not null,
  branch text not null check (branch in ('car', 'home', 'business', 'personal', 'pension')),
  policy_number text,
  coverages jsonb not null default '[]',
  premium_monthly numeric(12, 2) check (premium_monthly >= 0),
  starts_on date,
  ends_on date,
  source text not null check (source in ('surense', 'har_habituach', 'maslaka', 'policy_pdf', 'manual')),
  source_document_id uuid,
  fetched_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (agency_id, id),
  foreign key (agency_id, customer_id) references customers (agency_id, id),
  foreign key (agency_id, source_document_id) references documents (agency_id, id)
);

create table findings (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null,
  customer_id uuid not null,
  kind text not null check (kind in ('duplicate', 'missing', 'price')),
  branch text not null check (branch in ('car', 'home', 'business', 'personal', 'pension')),
  reason text not null check (reason <> ''),
  source text not null check (source <> ''),
  priority int not null default 3 check (priority between 1 and 5),
  decision text not null default 'pending' check (decision in ('pending', 'approved', 'rejected')),
  decision_reason text,
  decided_by uuid,
  decided_at timestamptz,
  outcome text check (outcome in ('sold', 'not_relevant', 'declined')),
  created_at timestamptz not null default now(),
  check (decision = 'pending' or (decided_by is not null and decided_at is not null)),
  foreign key (agency_id, customer_id) references customers (agency_id, id),
  foreign key (agency_id, decided_by) references users (agency_id, id)
);

create table communications (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null,
  customer_id uuid not null,
  channel text not null check (channel in ('whatsapp', 'sms', 'email', 'phone')),
  direction text not null check (direction in ('outbound', 'inbound')),
  body text not null,
  status text not null default 'draft' check (status in ('draft', 'queued', 'sent', 'failed', 'received', 'handled')),
  assigned_to uuid,
  due_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (agency_id, customer_id) references customers (agency_id, id),
  foreign key (agency_id, assigned_to) references users (agency_id, id)
);

-- גישת מנהל מערכת לתיק: רק אחרי אישור בעל הסוכנות, ולזמן מוגבל.
create table access_grants (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null,
  customer_id uuid not null,
  admin_id uuid not null references users (id),
  reason text not null check (length(trim(reason)) >= 5),
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied')),
  requested_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  expires_at timestamptz,
  check (status = 'pending' or (decided_by is not null and decided_at is not null)),
  check (status <> 'approved' or (expires_at is not null and expires_at <= decided_at + interval '24 hours')),
  foreign key (agency_id, customer_id) references customers (agency_id, id),
  foreign key (agency_id, decided_by) references users (agency_id, id)
);

do $$
declare t text;
begin
  foreach t in array array['customers','customer_assignments','customer_identity','documents','consents',
                           'policies','findings','communications','access_grants'] loop
    execute format('create index on %I (agency_id)', t);
  end loop;
  foreach t in array array['customer_assignments','documents','consents','policies','findings','communications','access_grants'] loop
    execute format('create index on %I (customer_id)', t);
  end loop;
end $$;

-- מי רואה את התיק המלא. גבייה אינה מופיעה כאן, ולכן לא רואה אותו לעולם.
create function app.can_view_case(p_customer uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp
return case app.role()
  when 'owner' then exists (
    select from public.customers c where c.id = p_customer and c.agency_id = app.agency_id())
  when 'agent' then exists (
    select from public.customers c
    where c.id = p_customer and c.agency_id = app.agency_id() and c.agent_id = app.user_id())
  when 'referent' then exists (
    select from public.customer_assignments a
    where a.customer_id = p_customer and a.agency_id = app.agency_id() and a.user_id = app.user_id())
  when 'platform_admin' then exists (
    select from public.access_grants g
    where g.customer_id = p_customer and g.agency_id = app.agency_id() and g.admin_id = app.user_id()
      and g.status = 'approved' and g.expires_at > now())
  else false end;
alter function app.can_view_case(uuid) owner to aido_system;
grant execute on function app.can_view_case(uuid) to aido_app;

grant select on customers, customer_assignments, access_grants, users, agencies to aido_system;

do $$
declare t text;
begin
  -- force: גם בעל הטבלאות כפוף להפרדה, לא רק התפקידים המוגבלים.
  foreach t in array array['agencies','users','customers','customer_assignments','customer_identity','documents',
                           'consents','policies','findings','communications','access_grants'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy system_all on %I to aido_system using (true) with check (true)', t);
  end loop;

  -- תהליך הרקע: כל הנתונים של הסוכנות שבהקשר, ולא מעבר לה.
  foreach t in array array['customers','customer_identity','documents','consents','policies','findings','communications'] loop
    execute format('create policy worker_agency on %I to aido_worker
      using (agency_id = app.agency_id()) with check (agency_id = app.agency_id())', t);
    execute format('grant select, insert, update on %I to aido_worker', t);
  end loop;

  -- האתר: תוכן התיק, רק למי שרשאי לראות את התיק המלא.
  foreach t in array array['customer_identity','documents','consents','policies','findings','communications'] loop
    execute format('create policy app_case on %I to aido_app
      using (agency_id = app.agency_id() and app.can_view_case(customer_id))
      with check (agency_id = app.agency_id() and app.can_view_case(customer_id) and app.role() <> ''platform_admin'')', t);
    execute format('grant select, insert, update on %I to aido_app', t);
  end loop;
end $$;

create policy app_agencies on agencies for select to aido_app
  using (id = app.agency_id() or app.role() = 'platform_admin');
grant select on agencies to aido_app;

-- עמודות הסיסמה והאימות לא נגישות לאתר ישירות, רק דרך הפונקציות ב-0002.
create policy app_users_read on users for select to aido_app using (agency_id = app.agency_id());
create policy app_users_insert on users for insert to aido_app
  with check (app.role() = 'owner' and agency_id = app.agency_id() and role <> 'platform_admin');
create policy app_users_update on users for update to aido_app
  using (app.role() = 'owner' and agency_id = app.agency_id())
  with check (app.role() = 'owner' and agency_id = app.agency_id() and role <> 'platform_admin');
grant select (id, agency_id, email, full_name, role, status, created_at) on users to aido_app;
grant insert (agency_id, email, full_name, role) on users to aido_app;
grant update (full_name, role, status) on users to aido_app;

create policy app_customers_read on customers for select to aido_app
  using (agency_id = app.agency_id() and (app.role() in ('owner', 'billing') or app.can_view_case(id)));
create policy app_customers_insert on customers for insert to aido_app
  with check (agency_id = app.agency_id() and app.role() = 'owner');
create policy app_customers_update on customers for update to aido_app
  using (agency_id = app.agency_id() and app.role() in ('owner', 'agent', 'referent') and app.can_view_case(id))
  with check (agency_id = app.agency_id());
grant select, insert, update on customers to aido_app;

create function app.guard_customer_agent() returns trigger language plpgsql as $$
begin
  if new.agent_id is distinct from old.agent_id and app.role() is distinct from 'owner' and session_user = 'aido_app' then
    raise exception 'only the agency owner may reassign a customer' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger guard_agent before update on customers for each row execute function app.guard_customer_agent();

create policy app_assign_read on customer_assignments for select to aido_app
  using (agency_id = app.agency_id() and (app.role() = 'owner' or user_id = app.user_id()));
create policy app_assign_insert on customer_assignments for insert to aido_app
  with check (agency_id = app.agency_id() and app.role() = 'owner');
create policy app_assign_delete on customer_assignments for delete to aido_app
  using (agency_id = app.agency_id() and app.role() = 'owner');
grant select, insert, delete on customer_assignments to aido_app;

create policy app_grants_read on access_grants for select to aido_app
  using (agency_id = app.agency_id() and
         (app.role() = 'owner' or (app.role() = 'platform_admin' and admin_id = app.user_id())));
create policy app_grants_request on access_grants for insert to aido_app
  with check (agency_id = app.agency_id() and app.role() = 'platform_admin' and admin_id = app.user_id()
              and status = 'pending');
create policy app_grants_decide on access_grants for update to aido_app
  using (agency_id = app.agency_id() and app.role() = 'owner')
  with check (agency_id = app.agency_id() and app.role() = 'owner' and decided_by = app.user_id());
grant select on access_grants to aido_app;
grant insert (agency_id, customer_id, admin_id, reason) on access_grants to aido_app;
grant update (status, decided_by, decided_at, expires_at) on access_grants to aido_app;
