import { createHash } from "node:crypto";
import { z } from "zod";
import { hashToken } from "@/auth/crypto";
import { normalizePhone } from "@/auth/phone";
import { audit, withPublic, withUser, type Role, type Tx, type UserContext } from "@/db/context";
import { cleanName, looksRight } from "@/documents/documents";
import { extension } from "@/documents/kinds";
import { getFile, putFile, removeFile } from "@/documents/storage";
import { CONSENT_VERSION, ID_FILES, MAX_FAMILY, MAX_ID_BYTES, MAX_ID_MB, type IdSide, type OpenLink } from "./form";

/** סיבה שהלקוח או העובד יכולים להבין ולתקן. כל שגיאה אחרת היא תקלה. */
export class LeadError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

/** כל עוד לא הוגדר אחרת, הטופס מציג אזהרה שמותר למלא רק פרטים מומצאים. */
export const leadsAreLive = () => process.env.LEADS_LIVE === "1";

/** ספרת ביקורת של ת"ז ישראלית. מספר קצר מושלם באפסים מובילים. */
export function normalizeId(input: string): string | null {
  const digits = input.replace(/[\s-]/g, "");
  if (!/^\d{5,9}$/.test(digits)) return null;
  const id = digits.padStart(9, "0");
  const sum = [...id].reduce((s, d, i) => { const n = Number(d) * (i % 2 ? 2 : 1); return s + (n > 9 ? n - 9 : n); }, 0);
  return id !== "000000000" && sum % 10 === 0 ? id : null;
}

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });
const pastDate = (message: string) => z.iso.date(message).refine((d) => d >= "1900-01-01" && d <= today(), message);
const personName = z.string("צריך למלא שם מלא.").trim().min(2, "צריך למלא שם מלא.").max(100, "השם ארוך מדי.");
const idNumber = z.string("צריך למלא תעודת זהות.").transform((v, ctx) => {
  const id = normalizeId(v);
  if (!id) { ctx.addIssue({ code: "custom", message: "מספר תעודת הזהות לא תקין. כדאי לבדוק את כל הספרות." }); return z.NEVER; }
  return id;
});
const freeText = (max: number) => z.string().trim().max(max, `אפשר לכתוב עד ${max} תווים.`).transform((v) => v || null).nullish();

const details = z.object({
  full_name: personName, id_number: idNumber,
  birth_date: pastDate("תאריך הלידה לא תקין."), id_issue_date: pastDate("תאריך ההנפקה לא תקין."),
  gender: z.enum(["female", "male"], "צריך לבחור מגדר."),
  phone: z.string("צריך למלא טלפון נייד.").transform((v, ctx) => {
    const phone = normalizePhone(v);
    if (!phone) { ctx.addIssue({ code: "custom", message: "צריך מספר נייד ישראלי, למשל 050-0000000." }); return z.NEVER; }
    return phone;
  }),
  email: z.string("צריך למלא מייל.").trim().toLowerCase().max(200).pipe(z.email("כתובת המייל לא תקינה.")),
  employer: freeText(100), notes: freeText(1000),
  consent: z.literal(true, "כדי לשלוח צריך לאשר את שמירת הפרטים."),
}).refine((v) => v.id_issue_date >= v.birth_date, "תאריך ההנפקה לא יכול להיות לפני תאריך הלידה.");

const family = z.array(z.object({
  relation: z.enum(["spouse", "child"]), full_name: personName, birth_date: pastDate("תאריך הלידה של בן המשפחה לא תקין."),
  id_number: z.preprocess((v) => (v === "" || v === undefined ? null : v), idNumber.nullable()),
})).max(MAX_FAMILY, `אפשר להוסיף עד ${MAX_FAMILY} בני משפחה.`)
  .refine((v) => v.filter((m) => m.relation === "spouse").length <= 1, "אפשר להוסיף בן או בת זוג אחת.");

function check<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    // הודעה באנגלית מגיעה רק מבקשה שהטופס עצמו לא היה שולח.
    const message = result.error.issues[0].message;
    throw new LeadError(/[א-ת]/.test(message) ? message : "הבקשה לא תקינה. כדאי לרענן את הדף.");
  }
  return result.data;
}

const KEY = /^[A-Za-z0-9_-]{43}$/;
/** המפתח נוצר בדפדפן של הלקוח, ובמסד נשמרת רק הטביעה שלו. */
function keyHash(key: unknown): string {
  if (typeof key !== "string" || !KEY.test(key)) throw new LeadError("הבקשה לא תקינה. כדאי לרענן את הדף.");
  return hashToken(key);
}
const EXPIRED = "עבר יותר מדי זמן מאז שהתחלת. צריך לפתוח שוב את הקישור.";

export async function openLink(token: string): Promise<OpenLink | null> {
  if (!/^[A-Za-z0-9_-]{12}$/.test(token)) return null;
  return withPublic(async (tx) => (await tx.query<OpenLink>("select * from app.link_open($1)", [token])).rows[0] ?? null);
}

export const checkDetails = (input: unknown) => check(details, input);

export async function createLead(token: unknown, key: unknown, input: unknown): Promise<void> {
  const hash = keyHash(key);
  const lead = checkDetails(input);
  const result = await withPublic(async (tx) => (await tx.query<{ result: string }>(
    "select app.lead_create($1, $2, $3, $4) as result", [String(token), hash, CONSENT_VERSION, JSON.stringify(lead)])).rows[0].result);
  if (result === "closed") throw new LeadError("הקישור כבר לא פעיל. כדאי לפנות לסוכנות.", 410);
  if (result === "busy") throw new LeadError("יש כרגע עומס. אפשר לנסות שוב בעוד כמה דקות.", 429);
}

export async function saveFamily(key: unknown, input: unknown): Promise<void> {
  const hash = keyHash(key);
  const members = check(family, input);
  const saved = await withPublic(async (tx) => (await tx.query<{ ok: boolean }>("select app.lead_set_family($1, $2) as ok", [hash, JSON.stringify(members)])).rows[0].ok);
  if (!saved) throw new LeadError(EXPIRED, 410);
}

/** כמו מסמך בתיק: הרישום והקובץ נשמרים יחד, ואם האחסון נכשל אין רישום. */
export async function addIdFile(key: unknown, side: IdSide, fileName: string, content: Buffer): Promise<void> {
  const hash = keyHash(key);
  const name = cleanName(fileName), ext = extension(name);
  if (!ID_FILES.includes(ext)) throw new LeadError("אפשר לצרף תמונה (jpg, png) או קובץ pdf.", 415);
  if (content.length === 0) throw new LeadError("הקובץ ריק.");
  if (content.length > MAX_ID_BYTES) throw new LeadError(`הקובץ גדול מ-${MAX_ID_MB} מגה.`, 413);
  if (!looksRight(ext, content)) throw new LeadError("הקובץ לא נפתח כתמונה או כ-pdf. כדאי לצלם שוב.", 415);
  const sha256 = createHash("sha256").update(content).digest("hex");
  let stored: { agency_id: string; file_id: string } | undefined;
  try {
    await withPublic(async (tx) => {
      const { rows } = await tx.query<{ agency_id: string; file_id: string; already: boolean }>("select * from app.lead_add_file($1, $2, $3, $4)", [hash, side, name, sha256]);
      if (!rows[0]) throw new LeadError(EXPIRED, 410);
      if (rows[0].already) return;
      stored = rows[0];
      await putFile(stored.agency_id, stored.file_id, content, sha256);
    });
  } catch (error) {
    if (stored) { const { agency_id, file_id } = stored; await removeFile(agency_id, file_id).catch(() => console.error("Orphaned file in storage", file_id)); }
    throw error;
  }
}

export const LEAD_ROLES = ["owner", "agent", "referent"] as const satisfies Role[];
export const LEAD_STATUSES = ["new", "in_progress", "customer", "not_relevant"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
export type LeadRow = { id: string; status: LeadStatus; full_name: string; phone: string; source: string; lead_type: string | null; lead_subtype: string | null; link_name: string | null; manager_name: string; created_at: Date };
/** רפרנט לא רואה את הקישורים עצמם, ולכן שם הקישור עשוי להיות ריק. */
const SELECT = `select l.id, l.status, l.full_name, l.phone, l.source, l.lead_type, l.lead_subtype, k.name as link_name, u.full_name as manager_name, l.created_at`;
const FROM = "from leads l join users u on u.id = l.manager_id left join marketing_links k on k.id = l.link_id";

export async function listLeads(tx: Tx): Promise<LeadRow[]> {
  const { rows } = await tx.query<LeadRow>(`${SELECT} ${FROM} order by l.created_at desc, l.id limit 200`);
  await audit(tx, { action: "view_list", entity: "leads", details: { lead_ids: rows.map((r) => r.id) } });
  return rows;
}

/** מחזיר false כשהליד לא נגיש, או כשמישהו אחר שינה אותו מאז שהדף נטען. */
export async function setLeadStatus(tx: Tx, id: string, seen: LeadStatus, status: LeadStatus): Promise<boolean> {
  return (await tx.query("update leads set status = $3 where id = $1 and status = $2", [id, seen, status])).rowCount === 1;
}

export type FullLead = LeadRow & {
  id_number: string; birth_date: string; id_issue_date: string; gender: "female" | "male"; email: string; employer: string | null; notes: string | null;
  handler_name: string | null; consented_at: Date; status_at: Date | null;
  family: { id: string; relation: "spouse" | "child"; full_name: string; id_number: string | null; birth_date: string }[];
  files: { id: string; side: IdSide; file_name: string }[];
};
export async function getLead(tx: Tx, id: string): Promise<FullLead | null> {
  const lead = (await tx.query(`${SELECT}, l.id_number, to_char(l.birth_date, 'DD.MM.YYYY') as birth_date, to_char(l.id_issue_date, 'DD.MM.YYYY') as id_issue_date,
    l.gender, l.email, l.employer, l.notes, l.consented_at, l.status_at, h.full_name as handler_name ${FROM} left join users h on h.id = l.handler_id where l.id = $1`, [id])).rows[0];
  if (!lead) return null;
  await audit(tx, { action: "view", entity: "leads", entityId: id });
  return {
    ...lead,
    family: (await tx.query("select id, relation, full_name, id_number, to_char(birth_date, 'DD.MM.YYYY') as birth_date from lead_family where lead_id = $1 order by relation desc, birth_date, id", [id])).rows,
    files: (await tx.query("select id, side, file_name from lead_files where lead_id = $1 order by array_position(array['front', 'back', 'appendix'], side)", [id])).rows,
  };
}

export async function downloadIdFile(ctx: UserContext, id: string): Promise<{ name: string; content: Buffer }> {
  const file = await withUser(ctx, async (tx) => {
    const { rows } = await tx.query<{ file_name: string; sha256: string }>("select file_name, sha256 from lead_files where id = $1", [id]);
    if (rows[0]) await audit(tx, { action: "download", entity: "lead_files", entityId: id });
    return rows[0];
  });
  const content = file && await getFile(ctx.agencyId!, id);
  if (!content) throw new LeadError("הקובץ לא נמצא.", 404);
  if (createHash("sha256").update(content).digest("hex") !== file.sha256) throw new LeadError("הקובץ השתנה מאז שנשלח, ולכן הוא לא נפתח.", 409);
  return { name: file.file_name, content };
}
