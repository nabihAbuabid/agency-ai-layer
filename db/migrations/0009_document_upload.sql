-- העלאת מסמך מהאתר. אותו קובץ לא נשמר פעמיים באותו תיק, גם אם שני עובדים העלו אותו יחד.
create unique index documents_same_file on documents (agency_id, customer_id, sha256);

-- מחיקה של קובץ שהועלה בטעות. מנהל מערכת עם גישה מאושרת קורא בלבד, ולכן הכלל כאן מגביל את app_case.
-- הרשאה חתומה היא ההוכחה שהלקוח הסכים, ולכן רק בעל הסוכנות מוחק אותה.
grant delete on documents to aido_app;
create policy app_delete on documents as restrictive for delete to aido_app
  using (app.role() = 'owner' or (app.role() in ('agent', 'referent') and kind <> 'signed_consent'));

-- מי העלה ידנית. ריק = הקובץ נקלט בלי עובד. האתר לא יכול לרשום עובד אחר, או לשנות מסמך אחרי שנקלט.
alter table documents add column uploaded_by uuid default app.user_id(),
  add foreign key (agency_id, uploaded_by) references users (agency_id, id);
create policy app_upload on documents as restrictive for insert to aido_app with check (uploaded_by = app.user_id());
revoke update on documents from aido_app;
