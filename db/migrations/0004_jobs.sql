-- תור משימות: תור אחד לכל סוכנות, פעולה אחת בכל רגע, ורשימת כשלים.

create table jobs (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references agencies (id),
  customer_id uuid,
  kind text not null,
  payload jsonb not null default '{}',
  -- אותה פעולה עם אותו מפתח לא נכנסת לתור פעמיים.
  idempotency_key text not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed', 'resolved')),
  attempts int not null default 0,
  max_attempts int not null default 5 check (max_attempts between 1 and 20),
  run_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz,
  reason_code text,
  reason text,
  result jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  resolved_by uuid,
  resolution_note text,
  unique (agency_id, idempotency_key),
  check ((status = 'running') = (lease_token is not null and lease_until is not null)),
  check (status <> 'failed' or (reason_code is not null and reason is not null)),
  foreign key (agency_id, customer_id) references customers (agency_id, id),
  foreign key (agency_id, created_by) references users (agency_id, id)
);
create unique index one_running_job_per_agency on jobs (agency_id) where status = 'running';
create index on jobs (run_at) where status = 'queued';
create index on jobs (agency_id, status);

alter table jobs enable row level security;
alter table jobs force row level security;
create policy system_all on jobs to aido_system using (true) with check (true);
create policy worker_agency on jobs to aido_worker
  using (agency_id = app.agency_id()) with check (agency_id = app.agency_id() and status = 'queued');
create policy app_read on jobs for select to aido_app
  using (agency_id = app.agency_id() and (app.role() = 'owner' or app.can_view_case(customer_id)));
create policy app_insert on jobs for insert to aido_app
  with check (agency_id = app.agency_id() and created_by = app.user_id() and app.role() <> 'platform_admin'
              and (app.role() = 'owner' or app.can_view_case(customer_id)));
grant select, insert, update on jobs to aido_system;
grant select on jobs to aido_app, aido_worker;
grant insert (agency_id, customer_id, kind, payload, idempotency_key, max_attempts, run_at, created_by)
  on jobs to aido_app, aido_worker;

create function app.job_audit(j public.jobs, p_action text, p_details jsonb default '{}') returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  perform set_config('app.agency_id', j.agency_id::text, true), set_config('app.job_id', j.id::text, true);
  perform app.audit(p_action, 'jobs', j.id::text, j.customer_id, jsonb_build_object('kind', j.kind) || p_details);
end $$;

create function app.job_created() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  perform app.audit('job_queued', 'jobs', new.id::text, new.customer_id, jsonb_build_object('kind', new.kind));
  return null;
end $$;
create trigger audit_created after insert on jobs for each row execute function app.job_created();

-- כישלון: ניסיון נוסף אחרי 1, 4, 16, 64 דקות וכן הלאה (עד 6 שעות), או מעבר לרשימת הכשלים.
create function app.job_fail_row(j public.jobs, p_code text, p_reason text, p_permanent boolean) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare final boolean := p_permanent or j.attempts >= j.max_attempts;
begin
  update public.jobs set
    status = case when final then 'failed' else 'queued' end,
    run_at = case when final then run_at
             else now() + least(interval '1 minute' * power(4, j.attempts - 1), interval '6 hours') end,
    finished_at = case when final then now() end,
    lease_token = null, lease_until = null, reason_code = p_code, reason = p_reason
  where id = j.id;
  perform app.job_audit(j, case when final then 'job_failed' else 'job_retry' end,
                        jsonb_build_object('code', p_code, 'attempt', j.attempts));
end $$;

create function app.job_claim(p_agency uuid, p_lease_seconds int) returns setof jobs
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare j public.jobs;
begin
  -- תופס אחד בכל רגע, כדי ששני תהליכים לא יבחרו משימה לאותה סוכנות.
  perform pg_advisory_xact_lock(hashtext('app.job_claim'));
  -- תהליך שנפל באמצע: המשימה חוזרת לתור ולא נעלמת.
  for j in select * from public.jobs where status = 'running' and lease_until < now() for update loop
    perform app.job_fail_row(j, 'WORKER_LOST', 'תהליך הרקע הפסיק באמצע הפעולה', false);
  end loop;
  return query
    update public.jobs set status = 'running', attempts = attempts + 1, lease_token = gen_random_uuid(),
      lease_until = now() + make_interval(secs => p_lease_seconds)
    where id = (
      select q.id from public.jobs q
      where q.status = 'queued' and q.run_at <= now() and (p_agency is null or q.agency_id = p_agency)
        and not exists (select from public.jobs r where r.agency_id = q.agency_id and r.status = 'running')
      order by q.run_at, q.created_at limit 1 for update)
    returning *;
end $$;

create function app.job_heartbeat(p_job uuid, p_lease uuid, p_lease_seconds int) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  update public.jobs set lease_until = now() + make_interval(secs => p_lease_seconds)
  where id = p_job and lease_token = p_lease and status = 'running';
  return found;
end $$;

create function app.job_complete(p_job uuid, p_lease uuid, p_result jsonb) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare j public.jobs;
begin
  update public.jobs set status = 'succeeded', result = p_result, finished_at = now(),
    lease_token = null, lease_until = null, reason_code = null, reason = null
  where id = p_job and lease_token = p_lease and status = 'running' returning * into j;
  if not found then return false; end if;
  perform app.job_audit(j, 'job_succeeded', jsonb_build_object('attempt', j.attempts));
  return true;
end $$;

create function app.job_fail(p_job uuid, p_lease uuid, p_code text, p_reason text, p_permanent boolean) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare j public.jobs;
begin
  select * into j from public.jobs where id = p_job and lease_token = p_lease and status = 'running' for update;
  if not found then return false; end if;
  perform app.job_fail_row(j, p_code, p_reason, p_permanent);
  return true;
end $$;

-- החלטת אדם על כשל: לנסות שוב, או לסמן שטופל ידנית.
create function app.job_decide(p_job uuid, p_retry boolean, p_note text default null) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare j public.jobs;
begin
  select * into j from public.jobs where id = p_job and agency_id = app.agency_id() and status = 'failed' for update;
  if not found or app.role() = 'platform_admin' or not (app.role() = 'owner' or app.can_view_case(j.customer_id)) then
    return false;
  end if;
  if p_retry then
    update public.jobs set status = 'queued', attempts = 0, run_at = now(), finished_at = null,
      reason_code = null, reason = null where id = j.id;
  else
    update public.jobs set status = 'resolved', resolved_by = app.user_id(), resolution_note = p_note where id = j.id;
  end if;
  perform app.job_audit(j, case when p_retry then 'job_retried_by_user' else 'job_resolved_by_user' end);
  return true;
end $$;

-- מנהל מערכת רואה תקלות בלי תוכן המשימה ובלי שם הלקוח.
create function app.jobs_for_admin()
returns table (id uuid, customer_id uuid, kind text, status text, attempts int, reason_code text, reason text,
               run_at timestamptz, created_at timestamptz)
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select j.id, j.customer_id, j.kind, j.status, j.attempts, j.reason_code, j.reason, j.run_at, j.created_at
  from public.jobs j
  where app.role() = 'platform_admin' and j.agency_id = app.agency_id()
    and (j.status in ('failed', 'running') or (j.status = 'queued' and j.reason_code is not null))
  order by j.created_at desc limit 200
$$;

do $$
declare f text;
begin
  foreach f in array array['job_audit(jobs,text,jsonb)','job_created()','job_fail_row(jobs,text,text,boolean)',
                           'job_claim(uuid,int)','job_heartbeat(uuid,uuid,int)','job_complete(uuid,uuid,jsonb)',
                           'job_fail(uuid,uuid,text,text,boolean)','job_decide(uuid,boolean,text)','jobs_for_admin()'] loop
    execute format('alter function app.%s owner to aido_system', f);
  end loop;
end $$;
grant execute on function app.job_claim(uuid, int), app.job_heartbeat(uuid, uuid, int), app.job_complete(uuid, uuid, jsonb),
  app.job_fail(uuid, uuid, text, text, boolean) to aido_worker;
grant execute on function app.job_decide(uuid, boolean, text), app.jobs_for_admin() to aido_app;
