import { audit, type Tx } from "@/db/context";

/**
 * קריאת תיקים. כל פונקציה כאן רושמת צפייה ביומן באותה עסקה שבה היא קוראת,
 * ולכן אין לקרוא טבלאות של לקוחות מהאתר בדרך אחרת.
 */

/** מאיפה נקרא התיק. קריאה של סוכן ה-AI נרשמת על שם העובד ששאל, עם סימון. */
export type Via = "chat";
const via = (v?: Via) => (v ? { via: v } : {});

export type CustomerRow = {
  id: string; full_name: string; phone: string | null; email: string | null;
  payment_status: "unknown" | "ok" | "overdue"; agent_name: string | null;
};

export async function listCustomers(tx: Tx, search = ""): Promise<CustomerRow[]> {
  const { rows } = await tx.query<CustomerRow>(
    `select c.id, c.full_name, c.phone, c.email, c.payment_status, u.full_name as agent_name
     from customers c left join users u on u.id = c.agent_id
     where $1 = '' or strpos(lower(c.full_name), lower($1)) > 0
     order by c.full_name, c.id limit 200`,
    [search.trim()],
  );
  await audit(tx, { action: "view_list", entity: "customers", details: { customer_ids: rows.map((r) => r.id) } });
  return rows;
}

const SECTIONS = {
  consents: `select s.id, s.kind, s.scope, s.status, s.signed_at, s.valid_until, s.revoked_at, u.full_name as revoked_by_name, s.revoked_by_link::int as by_link
             from consents s left join users u on u.id = s.revoked_by where s.customer_id = $1 order by s.created_at desc`,
  /** המצב הנוכחי של כל סוג, גם אם עוד לא נרשמה לו הסכמה. */
  consent_states: `select k.kind as id, k.kind, l.signed_at, l.valid_until, l.revoked_at, l.revoked_by_name, l.by_link, l.surense_done_at, l.surense_done_name,
                          case when l.status = 'signed' and l.valid_until < (now() at time zone 'Asia/Jerusalem')::date then 'expired' else coalesce(l.status, 'none') end as state,
                          -- כשכמה הרשאות בוטלו יחד, המשימות נספרות פעם אחת, בשורה הראשונה.
                          case when k.ord = min(k.ord) over (partition by l.revoked_at) then (select count(*)::int from jobs j
                            where j.customer_id = $1 and j.reason_code = 'CONSENT_REVOKED' and j.status = 'cancelled' and j.finished_at = l.revoked_at) else 0 end as stopped
                   from unnest(array['har_habituach', 'maslaka', 'policies', 'marketing']) with ordinality k(kind, ord)
                   left join lateral (
                     select s.status, s.signed_at, s.valid_until, s.revoked_at, s.revoked_by_link::int as by_link, s.surense_done_at,
                            u.full_name as revoked_by_name, d.full_name as surense_done_name
                     from consents s left join users u on u.id = s.revoked_by left join users d on d.id = s.surense_done_by
                     where s.customer_id = $1 and s.kind = k.kind
                     order by (s.status = 'revoked' and app.consent_revoked($1, k.kind)) desc, coalesce(s.revoked_at, s.signed_at, s.created_at) desc limit 1) l on true
                   order by k.ord`,
  policies: `select id, insurer, branch, policy_number, coverages::text as coverages, premium_monthly, starts_on, ends_on, source, fetched_at
             from policies where customer_id = $1 order by branch, insurer`,
  findings: `select f.id, f.kind, f.branch, f.reason, f.source, f.priority, f.decision, f.decision_reason, f.decided_at, u.full_name as decided_by_name, f.outcome,
                    f.work_status, a.full_name as assigned_name
             from findings f left join users u on u.id = f.decided_by left join users a on a.id = f.assigned_to where f.customer_id = $1 order by f.priority, f.created_at`,
  communications: "select id, channel, direction, body, status, created_at from communications where customer_id = $1 order by created_at desc limit 50",
  documents: `select d.id, d.kind, d.file_name, d.read_status, d.created_at, u.full_name as uploaded_by_name
              from documents d left join users u on u.id = d.uploaded_by where d.customer_id = $1 order by d.created_at desc`,
} as const;

export type CaseRow = Record<string, string | number | Date | null>;
export type CustomerCase = {
  customer: CustomerRow & { agent_id: string | null; preferred_channel: string | null };
  /** null כשלתפקיד אין הרשאה לתיק המלא (גבייה). */
  full: ({ identity: CaseRow | null } & Record<keyof typeof SECTIONS, CaseRow[]>) | null;
};

export async function getCase(tx: Tx, customerId: string, from?: Via): Promise<CustomerCase | null> {
  const { rows } = await tx.query(
    `select c.id, c.full_name, c.phone, c.email, c.payment_status, c.preferred_channel, c.agent_id,
            u.full_name as agent_name, app.can_view_case(c.id) as full_access
     from customers c left join users u on u.id = c.agent_id where c.id = $1`,
    [customerId],
  );
  if (!rows[0]) return null;
  const { full_access, ...customer } = rows[0];
  let full: CustomerCase["full"] = null;
  if (full_access) {
    const identity = await tx.query(
      `select id_number, to_char(id_issue_date, 'DD.MM.YYYY') as id_issue_date, to_char(birth_date, 'DD.MM.YYYY') as birth_date
       from customer_identity where customer_id = $1`, [customerId]);
    const sections = {} as Record<keyof typeof SECTIONS, CaseRow[]>;
    for (const name of Object.keys(SECTIONS) as (keyof typeof SECTIONS)[]) {
      sections[name] = (await tx.query<CaseRow>(SECTIONS[name], [customerId])).rows;
    }
    full = { identity: identity.rows[0] ?? null, ...sections };
  }
  await audit(tx, {
    action: "view", entity: "customers", entityId: customerId, customerId,
    details: { scope: full ? "full" : "contact", ...via(from) },
  });
  return { customer, full };
}

export const REVOCABLE = ["har_habituach", "maslaka", "policies", "marketing"] as const;

/**
 * רושם שהלקוח ביטל הרשאה או ביקש לא לקבל הודעות. מי ביטל ומתי, וגם עצירת מה שמחכה בתור, נקבעים במסד.
 * כשעוד לא נרשמה הסכמה נוצרת שורת ביטול, כדי שהבקשה תיחסם גם אז. false: התיק לא נמצא או שאין אליו גישה.
 */
export async function revokeConsent(tx: Tx, customerId: string, kind: (typeof REVOCABLE)[number]): Promise<boolean> {
  // הנעילה מונעת רישום כפול כששני עובדים מבטלים יחד.
  const found = await tx.query("select agency_id from customers where id = $1 and app.can_view_case(id) for update", [customerId]);
  if (!found.rows[0]) return false;
  await tx.query("update consents set status = 'revoked' where customer_id = $1 and kind = $2 and status <> 'revoked'", [customerId, kind]);
  await tx.query(`insert into consents (agency_id, customer_id, kind, scope, wording_version, status)
    select $1, $2, $3, 'ביטול לבקשת הלקוח', 'none', 'revoked' where not app.consent_revoked($2, $3)`, [found.rows[0].agency_id, customerId, kind]);
  return true;
}

export type Decision = "approved" | "rejected";

/**
 * שומר החלטה על ממצא. seen הוא מה שהוצג לסוכן: אם ההחלטה השתנתה בינתיים מוחזר false, כדי לא לדרוס החלטה של אדם אחר.
 * ממצא שהטיפול בו נסגר צריך לפתוח מחדש ברשימת העבודה לפני שמשנים את ההחלטה.
 * מי החליט ומתי נקבע במסד, וגם השינוי נרשם ביומן משם.
 */
export async function decideFinding(tx: Tx, f: {
  id: string; customerId: string; seenDecision: string; seenAt: string | null; decision: Decision; reason: string | null;
}): Promise<boolean> {
  const { rowCount } = await tx.query(
    `update findings set decision = $1, decision_reason = $2
     where id = $3 and customer_id = $4 and decision = $5 and work_status <> 'closed' and date_trunc('milliseconds', decided_at) is not distinct from $6::timestamptz`,
    [f.decision, f.reason, f.id, f.customerId, f.seenDecision, f.seenAt]);
  return rowCount === 1;
}

/** רשימה מקוצרת לצ'אט: עד 50 שורות, ומספר השורות הכולל. */
export type Listed<T> = { rows: T[]; total: number };
type Found = { customer_id: string; customer: string };

async function list<T extends Found>(tx: Tx, entity: string, from: Via, sql: string, values: unknown[]): Promise<Listed<T>> {
  const { rows } = await tx.query<T & { total: string }>(`select *, count(*) over () as total from (${sql}) found order by ord, customer, customer_id limit 50`, values);
  await audit(tx, { action: "view_list", entity, details: { customer_ids: [...new Set(rows.map((r) => r.customer_id))], ...via(from) } });
  return { rows, total: Number(rows[0]?.total ?? 0) };
}

export const searchCustomers = (tx: Tx, name: string, from: Via) => list<Found & { agent_name: string | null }>(tx, "customers", from,
  `select c.id as customer_id, c.full_name as customer, u.full_name as agent_name, 0 as ord
   from customers c left join users u on u.id = c.agent_id
   where app.can_view_case(c.id) and ($1 = '' or strpos(lower(c.full_name), lower($1)) > 0)`, [name.trim()]);

const validConsent = (kind: string) => `not exists (select from consents s where s.customer_id = c.id and s.kind = '${kind}' and s.status = 'signed'
  and (s.valid_until is null or s.valid_until >= (now() at time zone 'Asia/Jerusalem')::date) and not app.consent_revoked(c.id, s.kind))`;
/** מה יכול להיות חסר בתיק. הרשאה חסרה היא גם הרשאה שלא נחתמה, בוטלה או פגה. */
const MISSING = {
  phone: "c.phone is null", id_number: "i.id_number is null", id_issue_date: "i.id_issue_date is null", birth_date: "i.birth_date is null",
  maslaka: validConsent("maslaka"), policies: validConsent("policies"), har_habituach: validConsent("har_habituach"),
} as const;
export type Missing = keyof typeof MISSING;
export const MISSING_KINDS = Object.keys(MISSING) as [Missing, ...Missing[]];

export const listMissing = (tx: Tx, what: Missing, from: Via) => list<Found>(tx, "customers", from,
  `select c.id as customer_id, c.full_name as customer, 0 as ord
   from customers c left join customer_identity i on i.customer_id = c.id
   where app.can_view_case(c.id) and ${MISSING[what]}`, []);

export type FindingFilter = { customerId?: string; decision?: string; branch?: string };
export const listFindings = (tx: Tx, f: FindingFilter, from: Via) => list<Found & {
  id: string; kind: string; branch: string; reason: string; source: string; priority: number; decision: string; outcome: string | null; created_at: Date;
}>(tx, "findings", from,
  `select f.id, f.kind, f.branch, f.reason, f.source, f.priority, f.decision, f.outcome, f.created_at,
          c.id as customer_id, c.full_name as customer, f.priority as ord
   from findings f join customers c on c.id = f.customer_id
   where ($1::uuid is null or f.customer_id = $1) and ($2::text is null or f.decision = $2) and ($3::text is null or f.branch = $3)`,
  [f.customerId ?? null, f.decision ?? null, f.branch ?? null]);

export const listFailures = (tx: Tx, customerId: string | undefined, from: Via) => list<Found & {
  id: string; kind: string; status: string; attempts: number; reason: string; run_at: Date; created_at: Date;
}>(tx, "jobs", from,
  `select j.id, j.kind, j.status, j.attempts, j.reason, j.run_at, j.created_at,
          c.id as customer_id, c.full_name as customer, case j.status when 'failed' then 0 else 1 end as ord
   from jobs j join customers c on c.id = j.customer_id
   where (j.status = 'failed' or (j.status = 'queued' and j.reason_code is not null)) and ($1::uuid is null or j.customer_id = $1)`,
  [customerId ?? null]);


/** רושם מסמך חדש. הקובץ עצמו נשמר ב-src/documents, באותה עסקה. */
export async function addDocument(tx: Tx, d: { customerId: string; kind: string; name: string; sha256: string }): Promise<{ id: string } | "no_case" | "duplicate"> {
  const found = await tx.query("select agency_id from customers where id = $1 and app.can_view_case(id)", [d.customerId]);
  if (!found.rows[0]) return "no_case";
  const { rows } = await tx.query<{ id: string }>(
    `insert into documents (agency_id, customer_id, kind, file_name, sha256) values ($1, $2, $3, $4, $5)
     on conflict (agency_id, customer_id, sha256) do nothing returning id`,
    [found.rows[0].agency_id, d.customerId, d.kind, d.name, d.sha256]);
  return rows[0] ?? "duplicate";
}

/** פרטי מסמך לצורך הורדה. ההורדה נרשמת ביומן. */
export async function openDocument(tx: Tx, id: string): Promise<{ file_name: string; sha256: string } | null> {
  const { rows } = await tx.query<{ customer_id: string; file_name: string; sha256: string }>("select customer_id, file_name, sha256 from documents where id = $1", [id]);
  if (!rows[0]) return null;
  const { customer_id, ...file } = rows[0];
  await audit(tx, { action: "download", entity: "documents", entityId: id, customerId: customer_id });
  return file;
}

/** מוחק את הרישום. המחיקה נרשמת ביומן מהמסד. מסמך שפוליסה נקראה ממנו לא נמחק, כי הוא המקור שלה. */
export async function deleteDocument(tx: Tx, d: { id: string; customerId: string }): Promise<"deleted" | "missing" | "in_use" | "owner_only"> {
  const used = await tx.query("select from policies where source_document_id = $1 limit 1", [d.id]);
  if (used.rowCount) return "in_use";
  const { rowCount } = await tx.query("delete from documents where id = $1 and customer_id = $2", [d.id, d.customerId]);
  if (rowCount) return "deleted";
  // המסד חסם את המחיקה, אבל המסמך עדיין מוצג לעובד. צריך להסביר לו למה.
  const blocked = await tx.query("select from documents where id = $1 and customer_id = $2 and kind = 'signed_consent' and app.role() in ('agent', 'referent')", [d.id, d.customerId]);
  return blocked.rowCount ? "owner_only" : "missing";
}
