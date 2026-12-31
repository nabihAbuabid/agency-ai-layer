-- מצב הטיפול בליד. "הפך ללקוח" נקבע ביד, עד שיזוהה לבד מול שורנס (ק5).
alter table leads
  add column status text not null default 'new' check (status in ('new', 'in_progress', 'customer', 'not_relevant')),
  add column status_at timestamptz;

grant select (status, status_at), update (status) on leads to aido_app;
-- מי שרואה ליד יכול גם לעדכן את המצב שלו, ורק אותו.
create policy app_update on leads for update to aido_app using (agency_id = app.agency_id() and case app.role()
  when 'owner' then true
  when 'agent' then app.user_id() in (manager_id, handler_id)
  when 'referent' then handler_id = app.user_id()
  else false end);

create function app.set_lead_status_at() returns trigger language plpgsql as $$
begin
  new.status_at := now();
  return new;
end $$;
create trigger status_at before update of status on leads for each row
  when (new.status <> old.status) execute function app.set_lead_status_at();
