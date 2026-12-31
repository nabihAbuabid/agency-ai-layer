import { audit, withPublic, type Tx } from "@/db/context";

/** הדף שבו הלקוח מבטל בעצמו. פתוח בלי כניסה, ולכן המסד מחזיר לו רק את שם הסוכנות ומה כבר הופסק. */
export type OptOut = { agency_name: string; messages_stopped: boolean; permissions_stopped: boolean };
const TOKEN = /^[0-9a-f]{32}$/;

export async function openOptOut(token: string): Promise<OptOut | null> {
  if (!TOKEN.test(token)) return null;
  return withPublic(async (tx) => (await tx.query<OptOut>("select * from app.optout_open($1)", [token])).rows[0] ?? null);
}

export async function stopByCustomer(token: string, what: { messages: boolean; permissions: boolean }): Promise<boolean> {
  if (!TOKEN.test(token)) return false;
  return withPublic(async (tx) => (await tx.query<{ ok: boolean }>("select app.optout_stop($1, $2, $3) as ok", [token, what.messages, what.permissions])).rows[0].ok);
}

/** הקישור האישי של הלקוח, ונוצר בפעם הראשונה שצריך אותו. גם שליחת ההודעות, כשתיבנה, תצרף אותו מכאן. */
export async function optOutToken(tx: Tx, customerId: string): Promise<string | null> {
  const find = async () => (await tx.query<{ token: string }>("select token from optout_links where customer_id = $1", [customerId])).rows[0]?.token;
  const existing = await find();
  if (existing) return existing;
  await tx.query("insert into optout_links (agency_id, customer_id) select agency_id, id from customers where id = $1 on conflict (customer_id) do nothing", [customerId]);
  return (await find()) ?? null;
}

export type SelfRevoked = { customer_id: string; full_name: string; at: Date };
/** לקוחות שהרשאה שלהם בוטלה מהקישור האישי, ועובד עוד לא סימן שביטל גם בשורנס. מי שחתם שוב בינתיים לא מופיע. */
const WAITING = `s.revoked_by_link and s.status = 'revoked' and s.surense_done_at is null and s.kind <> 'marketing' and app.consent_revoked(s.customer_id, s.kind)`;

export async function listSelfRevoked(tx: Tx): Promise<SelfRevoked[]> {
  const { rows } = await tx.query<SelfRevoked>(`select c.id as customer_id, c.full_name, max(s.revoked_at) as at
    from consents s join customers c on c.id = s.customer_id where ${WAITING} group by c.id, c.full_name order by at, c.id limit 50`);
  if (rows.length > 0) await audit(tx, { action: "view_list", entity: "consents", details: { customer_ids: rows.map((r) => r.customer_id) } });
  return rows;
}

/** seen הוא מועד הביטול שהוצג לעובד, כדי שלא יסומן ביטול חדש שהוא לא ראה. מי סימן ומתי נקבעים במסד. */
export async function markDoneInSurense(tx: Tx, customerId: string, seen: string): Promise<void> {
  await tx.query(`update consents s set surense_done_at = now() where s.customer_id = $1 and ${WAITING} and date_trunc('milliseconds', s.revoked_at) <= $2::timestamptz`, [customerId, seen]);
}
