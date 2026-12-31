-- ביטול הרשאה והסרה מדיוור (מ2-3). הביטול חוסם מיד כל שליפה או שליחה חדשה, ונאכף כאן, כדי שגם קוד שישכח לבדוק לא יעקוף אותו.
-- כאן נחסם מי שביטל. התנאי שצריך הרשאה חתומה ובתוקף הוא של מרשם ההסכמות (מ2-2).

-- מי רשם את הביטול. ריק כשלא עובד רשם אותו.
alter table consents add column revoked_by uuid,
  add foreign key (agency_id, revoked_by) references users (agency_id, id);

alter table jobs drop constraint jobs_status_check,
  add constraint jobs_status_check check (status in ('queued', 'running', 'succeeded', 'failed', 'resolved', 'cancelled'));
alter table communications drop constraint communications_status_check,
  add constraint communications_status_check check (status in ('draft', 'queued', 'sent', 'failed', 'received', 'handled', 'cancelled'));

-- הלקוח ביטל, ולא חתם שוב מאז. הרשאה שנחתמה לפני הביטול לא פותחת אותו, גם אם נרשמה אחריו.
create function app.consent_revoked(p_customer uuid, p_kind text) returns boolean language sql stable
return exists (
  select from public.consents r
  where r.customer_id = p_customer and r.kind = p_kind and r.status = 'revoked' and not exists (
    select from public.consents s
    where s.customer_id = r.customer_id and s.kind = r.kind and s.status = 'signed' and s.signed_at > r.revoked_at));

-- על אילו הרשאות נשענת משימה. ריק: לא מביאה מידע על הלקוח. null: סוג משימה שעוד לא הוחלט לגביו, והוא לא מבוצע.
-- קריאת התיק נשענת על כל השלוש, כי בשורנס המידע מכל המקורות מוצג יחד.
create function app.job_consents(p_kind text, p_customer uuid, p_payload jsonb) returns text[] language sql stable
return case
  when p_kind = 'surense.read_case' then array['maslaka', 'policies', 'har_habituach']
  when p_kind = 'surense.upload_document' then coalesce((
    select case d.kind when 'maslaka' then array['maslaka'] when 'policy' then array['policies'] when 'har_habituach' then array['har_habituach'] end
    from public.documents d where d.id::text = lower(p_payload ->> 'documentId') and d.customer_id = p_customer), '{}')
  when p_kind in ('surense.update_field', 'surense.signature_link', 'surense.finding_status') then '{}'::text[]
end;

create function app.job_blocked(p_kind text, p_customer uuid, p_payload jsonb) returns boolean language sql stable
return case when app.job_consents(p_kind, p_customer, p_payload) is not null then exists (
  select from unnest(app.job_consents(p_kind, p_customer, p_payload)) k where app.consent_revoked(p_customer, k)) end;

grant execute on function app.consent_revoked(uuid, text), app.job_consents(text, uuid, jsonb), app.job_blocked(text, uuid, jsonb)
  to aido_app, aido_worker, aido_system;

create function app.guard_consent() returns trigger language plpgsql as $$
begin
  -- בעל המסד מריץ רק מיגרציות וסקריפטים של התקנה.
  if session_user not in ('aido_app', 'aido_worker') then return new; end if;
  if tg_op = 'UPDATE' then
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
  new.revoked_by := case when new.status = 'revoked' then app.user_id() end;
  return new;
end $$;
create trigger guard_consent before insert or update on consents
  for each row execute function app.guard_consent();

-- מה שכבר מחכה בתור מבוטל באותה עסקה שבה נרשם הביטול.
create function app.stop_revoked() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  j public.jobs;
  current_job text := coalesce(current_setting('app.job_id', true), '');
begin
  if new.kind = 'marketing' then
    update public.communications set status = 'cancelled'
    where agency_id = new.agency_id and customer_id = new.customer_id
      and direction = 'outbound' and channel <> 'phone' and status = 'queued';
    return null;
  end if;
  for j in
    -- המפתח משתחרר, כדי שאחרי חתימה חדשה אפשר יהיה לבקש שוב את אותה פעולה.
    update public.jobs set status = 'cancelled', finished_at = now(), idempotency_key = idempotency_key || ':cancelled:' || id,
      reason_code = 'CONSENT_REVOKED', reason = 'הלקוח ביטל את ההרשאה'
    where agency_id = new.agency_id and customer_id = new.customer_id and status = 'queued'
      and (new.kind = any (app.job_consents(kind, customer_id, payload))
           or (kind = 'surense.signature_link' and payload ->> 'consent' = new.kind))
    returning *
  loop
    perform app.job_audit(j, 'job_cancelled');
  end loop;
  -- job_audit משאירה את מזהה המשימה בהקשר, והרישומים הבאים בעסקה לא שייכים לה.
  perform set_config('app.job_id', current_job, true);
  return null;
end $$;
alter function app.stop_revoked() owner to aido_system;
grant select on consents, documents to aido_system;
grant select, update on communications to aido_system;
create trigger stop_on_insert after insert on consents for each row
  when (new.status = 'revoked') execute function app.stop_revoked();
create trigger stop_on_update after update on consents for each row
  when (new.status = 'revoked' and old.status <> 'revoked') execute function app.stop_revoked();

-- מי שביקש הסרה לא מקבל שום הודעה מהמערכת, גם לא תזכורת. שיחת טלפון של הסוכן מותרת.
-- נבדק גם בכניסה לתור וגם בשליחה, כי הלקוח יכול לבקש הסרה ביניהן.
create function app.guard_message_optout() returns trigger language plpgsql as $$
begin
  if new.direction <> 'outbound' or new.channel = 'phone' or new.status not in ('queued', 'sent') then return new; end if;
  if tg_op = 'UPDATE' and (new.status, new.channel, new.direction, new.customer_id) is not distinct from (old.status, old.channel, old.direction, old.customer_id) then return new; end if;
  if app.consent_revoked(new.customer_id, 'marketing') then
    raise exception 'the customer asked not to receive messages' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger guard_optout before insert or update on communications
  for each row execute function app.guard_message_optout();
