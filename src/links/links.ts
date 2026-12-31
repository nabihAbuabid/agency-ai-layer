import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Role, Tx, UserContext } from "@/db/context";
import { isLeadType } from "./lead-types";

/** קישורים קבועים לערוצי שיווק. ההרשאות נאכפות במסד: בעל סוכנות רואה הכול, וסוכן רק קישורים שהוא המת"ל שלהם. */

export const LINK_ROLES = ["owner", "agent"] as const satisfies Role[];

/** הצעות בלבד. אפשר לכתוב מקור אחר. */
export const SOURCES = ["הרצאה", "אינסטגרם", "פייסבוק", "וואטסאפ", "אתר", "עמותת 60+", "חבר מביא חבר"];

const text = (max: number, message: string) => z.string().trim().min(2, message).max(max, `אפשר לכתוב עד ${max} תווים בכל שדה.`);
/** שדה ריק בטופס נשלח כמחרוזת ריקה. */
const optional = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : (v ?? null)), schema.nullable());
/** מתג כבוי לא נשלח בכלל. */
const flag = z.preprocess((v) => v === "on", z.boolean());
const NAME = "צריך לכתוב שם לקישור.", SOURCE = "צריך לבחור איפה מפרסמים את הקישור (שאלה 1).", MANAGER = "צריך לבחור מת\"ל.";

const input = z.object({
  name: text(80, NAME), source: text(60, SOURCE), active: flag, manager_id: z.uuid(MANAGER),
  proxy_maslaka: flag, proxy_har_habituach: flag, proxy_policies: flag,
  maslaka_account: optional(text(80, "שם חשבון המסלקה קצר מדי.")), license_holder_id: optional(z.uuid("צריך לבחור בעל רישיון.")),
  documents_step: flag, family_step: flag, auto_lead: flag,
  lead_type: optional(z.string()), lead_subtype: optional(z.string()), handler_id: optional(z.uuid("צריך לבחור גורם מטפל מהרשימה.")),
  employer_field: flag, notes_field: flag,
}).superRefine((v, ctx) => {
  if (!isLeadType(v.lead_type, v.lead_subtype)) ctx.addIssue({ code: "custom", message: "סוג הליד המשני לא מתאים לסוג הראשי. צריך לבחור שוב." });
  if (v.proxy_maslaka && !v.maslaka_account) ctx.addIssue({ code: "custom", message: "כשהמסלקה דלוקה צריך לכתוב חשבון מסלקה." });
  if ((v.proxy_har_habituach || v.proxy_policies) && !v.license_holder_id) ctx.addIssue({ code: "custom", message: "כשהר הביטוח או הפוליסות דלוקים צריך לבחור בעל רישיון." });
});
export type LinkInput = z.infer<typeof input>;

/** סיבה שהעובד יכול להבין ולתקן. */
export class LinkError extends Error {}

export function parseLink(data: FormData): LinkInput {
  // שדה שחסר לגמרי מקבל את אותה הודעה כמו שדה ריק.
  const result = input.safeParse({ name: "", source: "", manager_id: "", ...Object.fromEntries(data) });
  if (!result.success) throw new LinkError(result.error.issues[0].message);
  return result.data;
}

export type StaffOption = { id: string; full_name: string; role: Role };
/** מי יכול להיבחר בטופס. סוכן בוחר רק את עצמו כמת"ל. */
export async function linkStaff(tx: Tx, ctx: UserContext): Promise<{ managers: StaffOption[]; licensed: StaffOption[]; handlers: StaffOption[] }> {
  const { rows } = await tx.query<StaffOption>(
    "select id, full_name, role from users where status <> 'disabled' and role in ('owner', 'agent', 'referent') order by full_name, id");
  const licensed = rows.filter((u) => u.role !== "referent");
  return { licensed, handlers: rows, managers: ctx.role === "owner" ? licensed : licensed.filter((u) => u.id === ctx.userId) };
}

export type LinkRow = LinkInput & { id: string; token: string; manager_name: string; created_at: Date };
const SELECT = `select l.id, l.token, l.name, l.source, l.active, l.manager_id, l.proxy_maslaka, l.proxy_har_habituach, l.proxy_policies,
  l.maslaka_account, l.license_holder_id, l.documents_step, l.family_step, l.auto_lead, l.lead_type, l.lead_subtype, l.handler_id, l.employer_field,
  l.notes_field, l.created_at, u.full_name as manager_name from marketing_links l join users u on u.id = l.manager_id`;

export const listLinks = async (tx: Tx): Promise<LinkRow[]> =>
  (await tx.query<LinkRow>(`${SELECT} order by l.active desc, l.name, l.id`)).rows;
export const getLink = async (tx: Tx, id: string): Promise<LinkRow | null> =>
  (await tx.query<LinkRow>(`${SELECT} where l.id = $1`, [id])).rows[0] ?? null;

const COLUMNS = Object.keys(input.shape) as (keyof LinkInput)[];

/** קישור חדש כש-id ריק, אחרת עדכון. מחזיר את מזהה הקישור. */
export async function saveLink(tx: Tx, ctx: UserContext, id: string | null, link: LinkInput): Promise<string> {
  const before = id ? await getLink(tx, id) : null;
  if (id && !before) throw new LinkError("הקישור לא נמצא.");
  const staff = await linkStaff(tx, ctx);
  // עובד שהושבת אחרי שנבחר נשאר בקישור קיים, כדי שאפשר יהיה לערוך שדות אחרים.
  const allowed = (options: StaffOption[], value: string | null, was?: string | null) => !value || value === was || options.some((o) => o.id === value);
  if (!allowed(staff.managers, link.manager_id, before?.manager_id)) throw new LinkError(MANAGER);
  if (!allowed(staff.licensed, link.license_holder_id, before?.license_holder_id)) throw new LinkError("בעל הרישיון צריך להיות סוכן או בעל הסוכנות.");
  if (!allowed(staff.handlers, link.handler_id, before?.handler_id)) throw new LinkError("הגורם המטפל לא נמצא.");
  const values = COLUMNS.map((c) => link[c]);
  try {
    if (id) {
      await tx.query(`update marketing_links set ${COLUMNS.map((c, i) => `${c} = $${i + 2}`).join(", ")}, updated_at = now() where id = $1`, [id, ...values]);
      return id;
    }
    return (await tx.query<{ id: string }>(
      `insert into marketing_links (agency_id, token, ${COLUMNS.join(", ")}) values ($1, $2, ${COLUMNS.map((_, i) => `$${i + 3}`).join(", ")}) returning id`,
      [ctx.agencyId, randomBytes(9).toString("base64url"), ...values])).rows[0].id;
  } catch (error) {
    if ((error as { constraint?: string }).constraint === "marketing_links_name") throw new LinkError("כבר יש בסוכנות קישור בשם הזה. כדאי להוסיף לשם עיר או תאריך (שאלה 3).");
    throw error;
  }
}

export async function setLinkActive(tx: Tx, id: string, active: boolean): Promise<boolean> {
  return (await tx.query("update marketing_links set active = $2, updated_at = now() where id = $1", [id, active])).rowCount === 1;
}
