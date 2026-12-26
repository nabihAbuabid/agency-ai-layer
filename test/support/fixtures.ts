import { randomUUID } from "node:crypto";
import { afterAll } from "vitest";
import { Pool } from "pg";
import { closePools, type Role, type UserContext } from "@/db/context";

/** חיבור בעל המסד, להכנת נתונים ולבדיקת מה באמת נשמר. עוקף את ההפרדה, ולכן רק בבדיקות. */
export const owner = new Pool({ connectionString: process.env.DATABASE_OWNER_URL, max: 2 });

export type Agency = { id: string; users: Record<Exclude<Role, "platform_admin"> | "agent2", UserContext>; customers: string[] };

export async function addUser(role: Role, agencyId: string | null): Promise<UserContext> {
  const { rows } = await owner.query(
    "insert into users (agency_id, email, full_name, role) values ($1, $2, $3, $4) returning id",
    [agencyId, `${randomUUID()}@example.test`, `בדיקה ${role}`, role],
  );
  return { userId: rows[0].id, role, agencyId };
}

afterAll(async () => { await owner.end(); await closePools(); });

/** ת"ז מומצאת עם ספרת ביקורת תקינה. */
export function fakeId(): string {
  const base = String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
  const sum = [...base].reduce((s, d, i) => { const n = +d * (i % 2 ? 2 : 1); return s + (n > 9 ? n - 9 : n); }, 0);
  return base + ((10 - (sum % 10)) % 10);
}

/** סוכנות עם כל התפקידים ושלושה לקוחות: [0] של agent ומוקצה לרפרנט, [1] של agent2, [2] בלי סוכן. */
export async function makeAgency(name: string): Promise<Agency> {
  const id = (await owner.query("insert into agencies (name) values ($1) returning id", [name])).rows[0].id;
  const users = {
    owner: await addUser("owner", id), agent: await addUser("agent", id), agent2: await addUser("agent", id),
    referent: await addUser("referent", id), billing: await addUser("billing", id),
  };
  const customers: string[] = [];
  for (const [i, agent] of [users.agent.userId, users.agent2.userId, null].entries()) {
    const c = (await owner.query(
      "insert into customers (agency_id, full_name, phone, agent_id, payment_status) values ($1, $2, '050-0000000', $3, 'overdue') returning id",
      [id, `לקוח ${name} ${i}`, agent])).rows[0].id;
    customers.push(c);
    await owner.query("insert into customer_identity (agency_id, customer_id, id_number, birth_date) values ($1, $2, $3, '1980-01-01')", [id, c, fakeId()]);
    await owner.query("insert into consents (agency_id, customer_id, kind, scope, wording_version) values ($1, $2, 'policies', 'הכול', 'v1')", [id, c]);
    await owner.query("insert into policies (agency_id, customer_id, insurer, branch, source, fetched_at) values ($1, $2, 'חברה לדוגמה', 'personal', 'manual', now())", [id, c]);
    await owner.query("insert into findings (agency_id, customer_id, kind, branch, reason, source) values ($1, $2, 'duplicate', 'personal', 'בדיקה', 'בדיקה')", [id, c]);
    await owner.query("insert into communications (agency_id, customer_id, channel, direction, body) values ($1, $2, 'email', 'outbound', 'בדיקה')", [id, c]);
    await owner.query("insert into documents (agency_id, customer_id, kind, file_name, sha256) values ($1, $2, 'other', 'x.pdf', $3)", [id, c, "0".repeat(64)]);
  }
  await owner.query("insert into customer_assignments (agency_id, customer_id, user_id) values ($1, $2, $3)", [id, customers[0], users.referent.userId]);
  return { id, users, customers };
}
