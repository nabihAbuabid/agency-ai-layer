-- רשימת עבודה: ממצא שאושר מגיע לסוכן של התחום, ואם לא הוגדר כזה, לסוכן המטפל של הלקוח.

-- מה שבעל הסוכנות קובע לכל תחום. שורה שלא קיימת פירושה: בלי סוכן לתחום, ועדיפות 3.
create table branch_settings (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references agencies (id),
  branch text not null check (branch in ('car', 'home', 'business', 'personal', 'pension')),
  agent_id uuid,
  -- 1 הוא הדחוף ביותר.
  priority_missing int not null default 3 check (priority_missing between 1 and 5),
  priority_duplicate int not null default 3 check (priority_duplicate between 1 and 5),
  priority_price int not null default 3 check (priority_price between 1 and 5),
  updated_at timestamptz not null default now(),
  unique (agency_id, branch),
  foreign key (agency_id, agent_id) references users (agency_id, id)
);
alter table branch_settings enable row level security;
alter table branch_settings force row level security;
create policy system_all on branch_settings to aido_system using (true) with check (true);
-- תהליך הרקע לא קורא את ההגדרות. המסד מחיל אותן בעצמו על כל ממצא.
create policy app_owner on branch_settings to aido_app
  using (agency_id = app.agency_id() and app.role() = 'owner')
  with check (agency_id = app.agency_id() and app.role() = 'owner');
grant select, insert on branch_settings to aido_app;
grant update (agent_id, priority_missing, priority_duplicate, priority_price, updated_at) on branch_settings to aido_app;
grant select on branch_settings to aido_system;
create trigger audit after insert or update or delete on branch_settings for each row execute function app.audit_row();

alter table findings
  add column assigned_to uuid,
  add column work_status text not null default 'new' check (work_status in ('new', 'in_progress', 'closed')),
  add column closed_at timestamptz,
  add foreign key (agency_id, assigned_to) references users (agency_id, id);
create index on findings (assigned_to);
grant select, update on findings to aido_system;

-- ממצא בטיפול בלי אישור, או סגור בלי תוצאה, לא נשמר.
alter table findings
  add constraint findings_work_approved check (decision = 'approved' or (work_status = 'new' and assigned_to is null)),
  add constraint findings_closed_outcome check ((work_status = 'closed') = (outcome is not null) and (work_status = 'closed') = (closed_at is not null));

-- הסוכן שהממצא הוקצה לו רואה את התיק, גם אם הוא לא הסוכן המטפל. כשההקצאה עוברת לאחר, הגישה נסגרת.
create or replace function app.can_view_case(p_customer uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp
return case app.role()
  when 'owner' then exists (
    select from public.customers c where c.id = p_customer and c.agency_id = app.agency_id())
  when 'agent' then exists (
    select from public.customers c
    where c.id = p_customer and c.agency_id = app.agency_id() and c.agent_id = app.user_id())
    or exists (
    select from public.findings f
    where f.customer_id = p_customer and f.agency_id = app.agency_id() and f.assigned_to = app.user_id())
  when 'referent' then exists (
    select from public.customer_assignments a
    where a.customer_id = p_customer and a.agency_id = app.agency_id() and a.user_id = app.user_id())
  when 'platform_admin' then exists (
    select from public.access_grants g
    where g.customer_id = p_customer and g.agency_id = app.agency_id() and g.admin_id = app.user_id()
      and g.status = 'approved' and g.expires_at > now())
  else false end;

-- למי שייך ממצא. עובד מושבת או עובד שהפסיק להיות סוכן לא מקבל ממצאים. ריק: הממצא אצל בעל הסוכנות.
create function app.finding_agent(p_agency uuid, p_customer uuid, p_branch text) returns uuid
language sql stable security definer set search_path = pg_catalog, public, pg_temp
return coalesce(
  (select u.id from public.branch_settings s join public.users u on u.id = s.agent_id
   where s.agency_id = p_agency and s.branch = p_branch and u.status <> 'disabled' and u.role in ('agent', 'owner')),
  (select u.id from public.customers c join public.users u on u.id = c.agent_id
   where c.agency_id = p_agency and c.id = p_customer and u.status <> 'disabled' and u.role in ('agent', 'owner')));

-- ממצא סגור נשאר אצל מי שטיפל בו, כדי שהתוצאה תיזקף לו.
create function app.reassign_findings(p_agency uuid, p_customer uuid, p_branch text) returns void
language sql security definer set search_path = pg_catalog, public, pg_temp as $$
  update public.findings f set assigned_to = app.finding_agent(f.agency_id, f.customer_id, f.branch)
  where f.agency_id = p_agency and f.decision = 'approved' and f.work_status <> 'closed'
    and (p_customer is null or f.customer_id = p_customer) and (p_branch is null or f.branch = p_branch)
    and f.assigned_to is distinct from app.finding_agent(f.agency_id, f.customer_id, f.branch);
$$;
alter function app.finding_agent(uuid, uuid, text) owner to aido_system;
alter function app.reassign_findings(uuid, uuid, text) owner to aido_system;
-- רק הטריגרים שכאן מפעילים אותן.
revoke execute on function app.finding_agent(uuid, uuid, text), app.reassign_findings(uuid, uuid, text) from public;
grant execute on function app.finding_agent(uuid, uuid, text), app.reassign_findings(uuid, uuid, text) to aido_system;

create function app.guard_finding_work() returns trigger language plpgsql as $$
begin
  -- בעל המסד מריץ רק מיגרציות וסקריפטים. aido_system הוא ההקצאה והעדיפות שהמסד מחשב בעצמו.
  if session_user not in ('aido_app', 'aido_worker') or current_user = 'aido_system' then return new; end if;
  if tg_op = 'INSERT' then
    if (new.assigned_to, new.work_status, new.outcome) is distinct from (null::uuid, 'new', null::text) then
      raise exception 'a new finding cannot be assigned or handled' using errcode = '42501';
    end if;
    return new;
  end if;
  if (new.assigned_to, new.priority) is distinct from (old.assigned_to, old.priority) then
    raise exception 'assignment and priority follow the agency settings' using errcode = '42501';
  end if;
  if new.decision is distinct from old.decision then
    if old.work_status = 'closed' then
      raise exception 'a closed finding must be reopened before changing the decision' using errcode = '42501';
    end if;
    new.assigned_to := null;
    new.work_status := 'new';
    new.outcome := null;
    new.closed_at := null;
    return new;
  end if;
  new.closed_at := old.closed_at;
  if (new.work_status, new.outcome) is not distinct from (old.work_status, old.outcome) then return new; end if;
  if session_user <> 'aido_app' or new.decision <> 'approved'
     or not coalesce(app.role() = 'owner' or (app.role() = 'agent' and old.assigned_to = app.user_id()), false) then
    raise exception 'only the assigned agent or the agency owner may handle an approved finding' using errcode = '42501';
  end if;
  new.closed_at := case when new.work_status = 'closed' then now() end;
  return new;
end $$;
create trigger guard_work before insert or update on findings
  for each row execute function app.guard_finding_work();

-- העדיפות של ממצא חדש נקבעת לפי הסדר של הסוכנות. השם גורם לטריגר לרוץ אחרי הבדיקות.
create function app.set_finding_priority() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  select case new.kind when 'missing' then s.priority_missing when 'duplicate' then s.priority_duplicate else s.priority_price end
    into new.priority from public.branch_settings s where s.agency_id = new.agency_id and s.branch = new.branch;
  new.priority := coalesce(new.priority, 3);
  return new;
end $$;
alter function app.set_finding_priority() owner to aido_system;
create trigger set_priority before insert on findings for each row execute function app.set_finding_priority();

create function app.assign_finding() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  perform app.reassign_findings(new.agency_id, new.customer_id, new.branch);
  return null;
end $$;
alter function app.assign_finding() owner to aido_system;
-- אישור, או פתיחה מחדש של ממצא שנסגר כשההגדרות היו אחרות.
create trigger assign after update of decision, work_status on findings for each row
  when (new.decision = 'approved' and (old.decision <> 'approved' or (old.work_status = 'closed' and new.work_status <> 'closed')))
  execute function app.assign_finding();

create function app.apply_branch_settings() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  update public.findings f set priority = p.priority
  from (values ('missing', new.priority_missing), ('duplicate', new.priority_duplicate), ('price', new.priority_price)) p (kind, priority)
  where f.agency_id = new.agency_id and f.branch = new.branch and f.kind = p.kind and f.work_status <> 'closed' and f.priority <> p.priority;
  perform app.reassign_findings(new.agency_id, null, new.branch);
  return null;
end $$;
alter function app.apply_branch_settings() owner to aido_system;
create trigger apply after insert or update on branch_settings for each row execute function app.apply_branch_settings();

create function app.reassign_customer() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  perform app.reassign_findings(new.agency_id, new.id, null);
  return null;
end $$;
alter function app.reassign_customer() owner to aido_system;
create trigger reassign after update of agent_id on customers for each row
  when (new.agent_id is distinct from old.agent_id) execute function app.reassign_customer();

create function app.reassign_staff() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  perform app.reassign_findings(new.agency_id, null, null);
  return null;
end $$;
alter function app.reassign_staff() owner to aido_system;
create trigger reassign after update of role, status on users for each row
  when (new.role <> old.role or (new.status = 'disabled') <> (old.status = 'disabled')) execute function app.reassign_staff();

-- ממצאים שאושרו לפני שהייתה הקצאה.
select app.reassign_findings(id, null, null) from agencies;
