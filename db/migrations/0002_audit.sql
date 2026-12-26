-- יומן פעולות: הוספה בלבד. לא שומר ערכים של פרטי לקוח, רק אילו שדות השתנו.

create table audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default clock_timestamp(),
  agency_id uuid references agencies (id),
  actor_kind text not null check (actor_kind in ('user', 'model', 'system')),
  actor_user_id uuid references users (id),
  action text not null,
  entity text not null,
  entity_id text,
  customer_id uuid,
  job_id uuid,
  details jsonb not null default '{}'
);
create index on audit_log (agency_id, at desc);
create index on audit_log (customer_id, at desc);

create function app.audit_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'audit_log is append-only' using errcode = '42501';
end $$;
create trigger no_change before update or delete on audit_log for each row execute function app.audit_immutable();
create trigger no_truncate before truncate on audit_log for each statement execute function app.audit_immutable();

alter table audit_log enable row level security;
alter table audit_log force row level security;
create policy system_insert on audit_log for insert to aido_system with check (true);
create policy app_read on audit_log for select to aido_app
  using ((agency_id = app.agency_id() and app.role() in ('owner', 'platform_admin'))
         or (agency_id is null and app.role() = 'platform_admin'));
grant insert on audit_log to aido_system;
grant select on audit_log to aido_app;

-- הדרך היחידה לכתוב ליומן. זהות המבצע נלקחת מההקשר ומהחיבור, ולא מהקורא.
create function app.audit(p_action text, p_entity text, p_entity_id text default null,
                          p_customer uuid default null, p_details jsonb default '{}') returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare kind text;
begin
  kind := case
    when session_user = 'aido_worker' and current_setting('app.actor', true) = 'model' then 'model'
    when session_user = 'aido_worker' or app.user_id() is null then 'system'
    else 'user' end;
  insert into public.audit_log (agency_id, actor_kind, actor_user_id, action, entity, entity_id, customer_id, job_id, details)
  values (app.agency_id(), kind, app.user_id(), p_action, p_entity, p_entity_id, p_customer, app.job_id(), p_details);
end $$;
alter function app.audit(text, text, text, uuid, jsonb) owner to aido_system;
grant execute on function app.audit(text, text, text, uuid, jsonb) to aido_app, aido_worker;

-- כל שינוי נרשם מהמסד עצמו, כך שקוד שישכח לרשום לא יעקוף את היומן.
create function app.audit_row() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  n jsonb := case when tg_op = 'DELETE' then '{}' else to_jsonb(new) end;
  o jsonb := case when tg_op = 'INSERT' then '{}' else to_jsonb(old) end;
  r jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  changed jsonb;
  act text := lower(tg_op);
begin
  select coalesce(jsonb_agg(k order by k), '[]') into changed
  from jsonb_object_keys(r) k
  where n -> k is distinct from o -> k and k not in ('updated_at', 'created_at', 'id', 'agency_id', 'customer_id');
  if tg_op = 'UPDATE' and changed = '[]' then return null; end if;
  if tg_table_name = 'communications' and n ->> 'status' = 'sent' and o ->> 'status' is distinct from 'sent' then
    act := 'send';
  end if;
  perform app.audit(act, tg_table_name, coalesce(r ->> 'id', r ->> 'customer_id'),
    case when tg_table_name = 'customers' then (r ->> 'id')::uuid else (r ->> 'customer_id')::uuid end,
    jsonb_build_object('fields', changed)
      || case when r ? 'status' then jsonb_build_object('status', r ->> 'status') else '{}' end);
  return null;
end $$;
alter function app.audit_row() owner to aido_system;

do $$
declare t text;
begin
  foreach t in array array['customers','customer_assignments','customer_identity','documents','consents',
                           'policies','findings','communications','access_grants'] loop
    execute format('create trigger audit after insert or update or delete on %I
                    for each row execute function app.audit_row()', t);
  end loop;
end $$;
create trigger audit_insert after insert on users for each row execute function app.audit_row();
create trigger audit_update after update of full_name, role, status on users for each row execute function app.audit_row();
