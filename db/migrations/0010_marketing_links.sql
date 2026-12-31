-- קישורים קבועים לערוצי שיווק. לכל מקום שבו מפרסמים יש קישור משלו, וכך יודעים מאיפה הגיע הלקוח.
-- השדות זהים לטופס "יצירת קישור קבוע" בשורנס. הטופס שהלקוח ממלא והלידים עצמם נבנים בהמשך.

create table marketing_links (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references agencies (id),
  -- החלק הציבורי של הכתובת. אקראי, כדי שאי אפשר יהיה לנחש קישור של סוכנות אחרת.
  token text not null unique check (token ~ '^[A-Za-z0-9_-]{12}$'),
  name text not null check (length(trim(name)) between 2 and 80),
  source text not null check (length(trim(source)) between 2 and 60),
  active boolean not null default true,
  -- מת"ל: מי שיוגדר כסוכן המטפל של הלקוחות שיגיעו מהקישור.
  manager_id uuid not null,
  -- אילו ייפויי כוח הלקוח יתבקש לאשר.
  proxy_maslaka boolean not null default true,
  proxy_har_habituach boolean not null default true,
  proxy_policies boolean not null default true,
  maslaka_account text check (length(trim(maslaka_account)) between 2 and 80),
  license_holder_id uuid,
  documents_step boolean not null default true,
  family_step boolean not null default true,
  auto_lead boolean not null default true,
  -- סוג ראשי וסוג משני. הרשימה עצמה בקוד, ב-src/links/lead-types.ts.
  lead_type text check (length(trim(lead_type)) between 2 and 60),
  lead_subtype text check (length(trim(lead_subtype)) between 2 and 60),
  handler_id uuid,
  employer_field boolean not null default true,
  notes_field boolean not null default true,
  created_by uuid not null default app.user_id(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (agency_id, id),
  -- אי אפשר לבקש ייפוי כוח בלי לדעת על שם מי הוא.
  check (not proxy_maslaka or maslaka_account is not null),
  check (not (proxy_har_habituach or proxy_policies) or license_holder_id is not null),
  check (lead_subtype is null or lead_type is not null),
  foreign key (agency_id, manager_id) references users (agency_id, id),
  foreign key (agency_id, license_holder_id) references users (agency_id, id),
  foreign key (agency_id, handler_id) references users (agency_id, id),
  foreign key (agency_id, created_by) references users (agency_id, id)
);
-- שני קישורים באותו שם לא ניתנים להבחנה ברשימה.
create unique index marketing_links_name on marketing_links (agency_id, lower(trim(name)));

alter table marketing_links enable row level security;
alter table marketing_links force row level security;
create policy system_all on marketing_links to aido_system using (true) with check (true);
-- בעל הסוכנות מנהל את כל הקישורים. סוכן מנהל רק קישורים שהלקוחות שלהם יגיעו אליו, כי רק בעל הסוכנות מעביר לקוח בין סוכנים.
-- לתהליך הרקע אין כאן כלל, כי הוא לא משתמש בקישורים.
create policy app_links on marketing_links to aido_app
  using (agency_id = app.agency_id() and (app.role() = 'owner' or (app.role() = 'agent' and manager_id = app.user_id())))
  with check (agency_id = app.agency_id() and (app.role() = 'owner' or (app.role() = 'agent' and manager_id = app.user_id())));
create policy app_creator on marketing_links as restrictive for insert to aido_app with check (created_by = app.user_id());
grant select, insert on marketing_links to aido_app;
-- הכתובת לא משתנה אחרי שפורסמה, וקישור לא נמחק אלא מושבת, כדי שלא יאבד המקור של מי שכבר הגיע ממנו.
grant update (name, source, active, manager_id, proxy_maslaka, proxy_har_habituach, proxy_policies, maslaka_account, license_holder_id,
              documents_step, family_step, auto_lead, lead_type, lead_subtype, handler_id, employer_field, notes_field, updated_at) on marketing_links to aido_app;

create trigger audit after insert or update or delete on marketing_links for each row execute function app.audit_row();
