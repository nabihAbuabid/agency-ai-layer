-- אישור או דחייה של ממצא. הכללים נאכפים כאן, כדי שגם קוד שישכח לבדוק לא יעקוף אותם.

-- דחייה בלי נימוק לא נשמרת. באישור הנימוק הוא רשות, כי לממצא עצמו כבר יש נימוק.
alter table findings add constraint findings_rejection_reason
  check (decision <> 'rejected' or length(trim(coalesce(decision_reason, ''))) >= 2);

create function app.guard_finding_decision() returns trigger language plpgsql as $$
begin
  -- בעל המסד מריץ רק מיגרציות וסקריפטים של התקנה.
  if session_user not in ('aido_app', 'aido_worker') then return new; end if;
  if tg_op = 'INSERT' then
    if new.decision <> 'pending' then
      raise exception 'a new finding must wait for a decision' using errcode = '42501';
    end if;
    return new;
  end if;
  if (new.decision, new.decision_reason, new.decided_by, new.decided_at)
     is not distinct from (old.decision, old.decision_reason, old.decided_by, old.decided_at) then
    return new;
  end if;
  if session_user <> 'aido_app' or app.role() is null or app.role() not in ('owner', 'agent') then
    raise exception 'only the agency owner or an agent may decide on a finding' using errcode = '42501';
  end if;
  if new.decision = 'pending' then
    raise exception 'a decision can be changed but not removed' using errcode = '42501';
  end if;
  -- מי ומתי נקבעים מההקשר ולא מהבקשה, כדי שאי אפשר יהיה להחליט בשם אדם אחר.
  new.decided_by := app.user_id();
  new.decided_at := now();
  return new;
end $$;
create trigger guard_decision before insert or update on findings
  for each row execute function app.guard_finding_decision();

-- פנייה על ממצא מצביעה עליו, והמפתח הזר מוודא שזה ממצא של אותו לקוח.
alter table findings add unique (agency_id, customer_id, id);
alter table communications add column finding_id uuid,
  add foreign key (agency_id, customer_id, finding_id) references findings (agency_id, customer_id, id);

-- נבדק גם בכניסה לתור וגם בשליחה, כי הסוכן יכול לשנות את דעתו ביניהן.
create function app.guard_finding_message() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.finding_id is distinct from old.finding_id then
    raise exception 'a message cannot move to another finding' using errcode = '42501';
  end if;
  if new.finding_id is null or new.direction <> 'outbound' or new.status not in ('queued', 'sent') then return new; end if;
  if tg_op = 'UPDATE' and new.status = old.status then return new; end if;
  -- הנעילה מונעת שינוי החלטה באמצע השליחה.
  perform from public.findings where id = new.finding_id and decision = 'approved' for share;
  if not found then
    raise exception 'the finding is not approved' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger guard_finding before insert or update on communications
  for each row execute function app.guard_finding_message();
