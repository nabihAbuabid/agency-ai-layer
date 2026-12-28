import { parseArgs } from "node:util";
import { Client } from "pg";
import { hashToken, newToken } from "@/auth/crypto";
import { env } from "@/env";

/**
 * יוצר את בעל הסוכנות הראשון, או מנהל מערכת של AiDo. שאר העובדים נוספים ממסך העובדים.
 *   npm run user:create -- --email a@b.co --name "שם" --agency "שם הסוכנות"
 *   npm run user:create -- --email a@b.co --name "שם" --platform-admin
 * או מפיק קישור הצטרפות חדש למי שכבר קיים, למשל בעל סוכנות שהחליף טלפון. הסיסמה והטלפון הקודמים מתבטלים.
 *   npm run user:create -- --email a@b.co --reset
 */
async function main() {
  const { values: v } = parseArgs({ options: {
    email: { type: "string" }, name: { type: "string" }, agency: { type: "string" }, "platform-admin": { type: "boolean" }, reset: { type: "boolean" },
  } });
  const valid = v.reset ? !v.name && !v.agency && !v["platform-admin"] : v.name && Boolean(v.agency) !== Boolean(v["platform-admin"]);
  if (!v.email || !valid) {
    throw new Error("Usage: --email <email> (--reset | --name <name> (--agency <name> | --platform-admin))");
  }
  const db = new Client({ connectionString: env("DATABASE_OWNER_URL") });
  await db.connect();
  try {
    await db.query("begin");
    let agencyId: string | null = null;
    if (v.agency) {
      const found = await db.query("select id from agencies where name = $1", [v.agency]);
      if (found.rows.length > 1) throw new Error("More than one agency has this name");
      agencyId = found.rows[0]?.id ?? (await db.query("insert into agencies (name) values ($1) returning id", [v.agency])).rows[0].id;
    }
    const { rows } = v.reset ? await db.query("select id from users where email = lower($1)", [v.email]) : await db.query("insert into users (agency_id, email, full_name, role) values ($1, lower($2), $3, $4) returning id",
      [agencyId, v.email, v.name, agencyId ? "owner" : "platform_admin"]);
    if (!rows[0]) throw new Error("No user has this email");
    const token = newToken();
    await db.query("select app.invite_user($1, $2)", [rows[0].id, hashToken(token)]);
    await db.query("commit");
    console.log(`One-time link, valid for 72 hours:\n${new URL(`/invite/${token}`, env("APP_URL"))}`);
  } finally {
    await db.end();
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
