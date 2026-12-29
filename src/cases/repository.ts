import { audit, type Tx } from "@/db/context";

/**
 * קריאת תיקים. כל פונקציה כאן רושמת צפייה ביומן באותה עסקה שבה היא קוראת,
 * ולכן אין לקרוא טבלאות של לקוחות מהאתר בדרך אחרת.
 */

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
  consents: "select id, kind, scope, status, signed_at, valid_until from consents where customer_id = $1 order by created_at desc",
  policies: `select id, insurer, branch, policy_number, premium_monthly, starts_on, ends_on, source, fetched_at
             from policies where customer_id = $1 order by branch, insurer`,
  findings: `select f.id, f.kind, f.branch, f.reason, f.source, f.priority, f.decision, f.decision_reason, f.decided_at, u.full_name as decided_by_name, f.outcome
             from findings f left join users u on u.id = f.decided_by where f.customer_id = $1 order by f.priority, f.created_at`,
  communications: "select id, channel, direction, body, status, created_at from communications where customer_id = $1 order by created_at desc limit 50",
  documents: "select id, kind, file_name, read_status, created_at from documents where customer_id = $1 order by created_at desc",
} as const;

export type CaseRow = Record<string, string | number | Date | null>;
export type CustomerCase = {
  customer: CustomerRow & { agent_id: string | null; preferred_channel: string | null };
  /** null כשלתפקיד אין הרשאה לתיק המלא (גבייה). */
  full: ({ identity: CaseRow | null } & Record<keyof typeof SECTIONS, CaseRow[]>) | null;
};

export async function getCase(tx: Tx, customerId: string): Promise<CustomerCase | null> {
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
    details: { scope: full ? "full" : "contact" },
  });
  return { customer, full };
}

export type Decision = "approved" | "rejected";

/**
 * שומר החלטה על ממצא. seen הוא מה שהוצג לסוכן: אם ההחלטה השתנתה בינתיים מוחזר false, כדי לא לדרוס החלטה של אדם אחר.
 * מי החליט ומתי נקבע במסד, וגם השינוי נרשם ביומן משם.
 */
export async function decideFinding(tx: Tx, f: {
  id: string; customerId: string; seenDecision: string; seenAt: string | null; decision: Decision; reason: string | null;
}): Promise<boolean> {
  const { rowCount } = await tx.query(
    `update findings set decision = $1, decision_reason = $2
     where id = $3 and customer_id = $4 and decision = $5 and date_trunc('milliseconds', decided_at) is not distinct from $6::timestamptz`,
    [f.decision, f.reason, f.id, f.customerId, f.seenDecision, f.seenAt]);
  return rowCount === 1;
}
