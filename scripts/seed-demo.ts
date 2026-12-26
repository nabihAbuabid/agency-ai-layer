import { randomUUID } from "node:crypto";
import { generateSecret } from "otplib";
import { Client } from "pg";
import { encrypt, hashPassword } from "@/auth/crypto";
import { env } from "@/env";

/** סוכנות הדגמה עם נתונים מומצאים בלבד. לא רץ על מסד שיש בו כבר סוכנויות. */
async function main() {
  const db = new Client({ connectionString: env("DATABASE_OWNER_URL") });
  await db.connect();
  try {
    if ((await db.query("select from agencies limit 1")).rowCount) throw new Error("The database already has agencies. Demo data not added");
    await db.query("begin");
    const password = randomUUID();
    const hash = await hashPassword(password);
    const secret = generateSecret();
    const agency = (await db.query("insert into agencies (name) values ('סוכנות לדוגמה') returning id")).rows[0].id;
    const users: Record<string, string> = {};
    for (const [role, name] of [["owner", "דנה בעלים"], ["agent", "יואב סוכן"], ["referent", "מיכל רפרנטית"], ["billing", "רון גבייה"], ["platform_admin", "צוות AiDo"]]) {
      users[role] = (await db.query(
        `insert into users (agency_id, email, full_name, role, status, password_hash, totp_secret_enc)
         values ($1, $2, $3, $4, 'active', $5, $6) returning id`,
        [role === "platform_admin" ? null : agency, `${role.replace("_", "-")}@demo.example`, name, role, hash, encrypt(secret)])).rows[0].id;
    }
    const people = [["ישראלה בדיקה", "111111118", null, "overdue"], ["דוגמה מומצא", "222222226", "052-0000002", "ok"], ["פלונית אלמונית", null, "052-0000003", "unknown"]];
    for (const [i, [name, idNumber, phone, payment]] of people.entries()) {
      const c = (await db.query("insert into customers (agency_id, full_name, phone, payment_status, agent_id) values ($1, $2, $3, $4, $5) returning id",
        [agency, name, phone, payment, i < 2 ? users.agent : null])).rows[0].id;
      await db.query("insert into customer_identity (agency_id, customer_id, id_number, birth_date) values ($1, $2, $3, '1981-04-03')", [agency, c, idNumber]);
      if (i > 0) continue;
      await db.query("insert into customer_assignments (agency_id, customer_id, user_id) values ($1, $2, $3)", [agency, c, users.referent]);
      for (const n of [1, 2]) await db.query(`insert into policies (agency_id, customer_id, insurer, branch, policy_number, premium_monthly, source, fetched_at)
        values ($1, $2, $3, 'personal', $4, 120, 'manual', now())`, [agency, c, `חברה ${n}`, `P-100${n}`]);
      await db.query(`insert into findings (agency_id, customer_id, kind, branch, reason, source)
        values ($1, $2, 'duplicate', 'personal', 'שתי פוליסות בריאות עם אותו כיסוי', 'P-1001, P-1002')`, [agency, c]);
      await db.query(`insert into jobs (agency_id, customer_id, kind, payload, idempotency_key, status, attempts, reason_code, reason, finished_at)
        values ($1, $2, 'surense.update_field', '{"field":"phone","value":"050-0000001"}', 'demo', 'failed', 1, 'UNKNOWN_SCREEN', 'הופיע מסך לא מוכר', now())`, [agency, c]);
    }
    await db.query("commit");
    console.log(`Demo users: owner@ agent@ referent@ billing@ platform-admin@demo.example\nPassword: ${password}\nAuthenticator key (all users): ${secret}`);
  } finally {
    await db.end();
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
