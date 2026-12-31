import { z } from "zod";
import { audit, type Role, type Tx, type UserContext } from "@/db/context";

/**
 * רשימת העבודה: ממצאים לפי סוכן, תחום ועדיפות. ההקצאה, העדיפות והרשאות העדכון נקבעות במסד (0011_worklist.sql).
 * כמו ב-repository.ts, כל קריאה של רשימה נרשמת ביומן.
 */

export const WORK_ROLES = ["owner", "agent"] as const satisfies Role[];
export const BRANCHES = ["car", "home", "business", "personal", "pension"] as const;
export const FINDING_KINDS = ["missing", "duplicate", "price"] as const;
export const OUTCOMES = ["sold", "not_relevant", "declined"] as const;
/** מצב הטיפול כפי שהוא נבחר במסך. סגירה היא תמיד עם תוצאה, ולכן אין בחירה של "נסגר" בלבד. */
export const WORK = ["new", "in_progress", ...OUTCOMES] as const;
export type Work = (typeof WORK)[number];

export const VIEWS = ["open", "pending", "new", "in_progress", "closed", "sold"] as const;
export type View = (typeof VIEWS)[number];
const VIEW_SQL: Record<View, string> = {
  open: "f.decision = 'approved' and f.work_status <> 'closed'",
  pending: "f.decision = 'pending'",
  new: "f.decision = 'approved' and f.work_status = 'new'",
  in_progress: "f.work_status = 'in_progress'",
  closed: "f.work_status = 'closed'",
  sold: "f.outcome = 'sold'",
};

/** ערך לא מוכר בכתובת מתעלמים ממנו, ולא מציגים שגיאה. */
const filter = z.object({
  view: z.enum(VIEWS).catch("open"),
  branch: z.enum(BRANCHES).nullable().catch(null),
  /** "none": ממצאים שאין להם סוכן. רק לבעל הסוכנות. */
  agent: z.union([z.uuid(), z.literal("none")]).nullable().catch(null),
});
export type WorkFilter = z.infer<typeof filter>;
export const parseFilter = (params: Record<string, unknown>): WorkFilter =>
  filter.parse({ view: params.view, branch: params.branch ?? null, agent: params.agent ?? null });

export type WorkRow = {
  id: string; customer_id: string; customer: string; kind: string; branch: string; reason: string; source: string; priority: number;
  decision: string; work: Work; agent_name: string | null; closed_at: Date | null;
};
export type Worklist = { rows: WorkRow[]; counts: Record<View | "found", number> };
export const LIST_LIMIT = 200;

/** סוכן מקבל את מה שהוקצה לו, ואת מה שמחכה להחלטה בתיקים שהוא רואה. בעל הסוכנות מקבל הכול. */
export async function getWorklist(tx: Tx, ctx: UserContext, f: WorkFilter): Promise<Worklist> {
  const scope = `from findings f join customers c on c.id = f.customer_id left join users u on u.id = f.assigned_to
    where ($1::text is null or f.branch = $1)
      and ($2::uuid is null or f.assigned_to = $2 or f.decision = 'pending')
      and ($3::text is null or (case when $3 = 'none' then f.decision = 'approved' and f.assigned_to is null else f.assigned_to::text = $3 end))`;
  const values = [f.branch, ctx.role === "owner" ? null : ctx.userId, ctx.role === "owner" ? f.agent : null];
  const counts = (await tx.query<Record<View | "found", number>>(
    `select count(*)::int as found, ${VIEWS.map((v) => `(count(*) filter (where ${VIEW_SQL[v]}))::int as ${v}`).join(", ")} ${scope}`, values)).rows[0];
  const { rows } = await tx.query<WorkRow>(
    `select f.id, c.id as customer_id, c.full_name as customer, f.kind, f.branch, f.reason, f.source, f.priority, f.decision,
            coalesce(f.outcome, f.work_status) as work, u.full_name as agent_name, f.closed_at
     ${scope} and ${VIEW_SQL[f.view]}
     order by ${f.view === "closed" || f.view === "sold" ? "f.closed_at desc" : "f.priority, f.created_at"}, f.id limit ${LIST_LIMIT}`, values);
  await audit(tx, { action: "view_list", entity: "findings", details: { customer_ids: [...new Set(rows.map((r) => r.customer_id))] } });
  return { rows, counts };
}

/** seen הוא המצב שהוצג לעובד. אם הוא השתנה בינתיים, או שהממצא כבר לא אצלו, מוחזר false. */
export async function setWork(tx: Tx, ctx: UserContext, w: { id: string; seen: Work; work: Work }): Promise<boolean> {
  const outcome = OUTCOMES.find((o) => o === w.work) ?? null;
  const { rowCount } = await tx.query(
    `update findings set work_status = $1, outcome = $2
     where id = $3 and decision = 'approved' and coalesce(outcome, work_status) = $4 and ($5::uuid is null or assigned_to = $5)`,
    [outcome ? "closed" : w.work, outcome, w.id, w.seen, ctx.role === "owner" ? null : ctx.userId]);
  return rowCount === 1;
}

export type BranchSettings = {
  branch: (typeof BRANCHES)[number]; agent_id: string | null; priority_missing: number; priority_duplicate: number; priority_price: number;
};
export type Agent = { id: string; full_name: string };

/** סוכנים, וגם בעל הסוכנות, שיכול לטפל בתחום בעצמו. */
export const listAgents = async (tx: Tx): Promise<Agent[]> =>
  (await tx.query<Agent>("select id, full_name from users where role in ('agent', 'owner') and status <> 'disabled' order by full_name, id")).rows;

export async function getSettings(tx: Tx): Promise<BranchSettings[]> {
  const { rows } = await tx.query<BranchSettings>("select branch, agent_id, priority_missing, priority_duplicate, priority_price from branch_settings");
  return BRANCHES.map((branch) => rows.find((r) => r.branch === branch)
    ?? { branch, agent_id: null, priority_missing: 3, priority_duplicate: 3, priority_price: 3 });
}

const priority = z.coerce.number().int().min(1).max(5);
const settings = z.object({
  branch: z.enum(BRANCHES), agent_id: z.preprocess((v) => v || null, z.uuid().nullable()),
  priority_missing: priority, priority_duplicate: priority, priority_price: priority,
});
/** השדות בטופס נקראים <שדה>.<תחום>. null: קלט לא תקין. */
export function parseSettings(data: FormData): BranchSettings[] | null {
  const parsed = z.array(settings).safeParse(BRANCHES.map((branch) => ({
    branch, ...Object.fromEntries(["agent_id", "priority_missing", "priority_duplicate", "priority_price"].map((k) => [k, data.get(`${k}.${branch}`)])),
  })));
  return parsed.success ? parsed.data : null;
}

/** המסד מחיל את השינוי מיד על כל הממצאים שעוד לא נסגרו. false: נבחר מי שכבר לא יכול לקבל ממצאים. */
export async function saveSettings(tx: Tx, ctx: UserContext, rows: BranchSettings[]): Promise<boolean> {
  const agents = new Set((await listAgents(tx)).map((a) => a.id));
  if (rows.some((r) => r.agent_id && !agents.has(r.agent_id))) return false;
  for (const r of rows) {
    await tx.query(
      `insert into branch_settings as s (agency_id, branch, agent_id, priority_missing, priority_duplicate, priority_price) values ($1, $2, $3, $4, $5, $6)
       on conflict (agency_id, branch) do update set agent_id = excluded.agent_id, priority_missing = excluded.priority_missing,
         priority_duplicate = excluded.priority_duplicate, priority_price = excluded.priority_price, updated_at = now()`,
      [ctx.agencyId, r.branch, r.agent_id, r.priority_missing, r.priority_duplicate, r.priority_price]);
  }
  return true;
}
