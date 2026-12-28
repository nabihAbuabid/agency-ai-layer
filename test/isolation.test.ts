import { beforeAll, describe, expect, test } from "vitest";
import { withUser, withWorker, type UserContext } from "@/db/context";
import { getCase, listCustomers } from "@/cases/repository";
import { addUser, makeAgency, owner, type Agency } from "./support/fixtures";

const CASE_TABLES = ["customer_identity", "documents", "consents", "policies", "findings", "communications"];
let a: Agency, b: Agency;
beforeAll(async () => { a = await makeAgency("א"); b = await makeAgency("ב"); });

const seen = (ctx: UserContext, table: string, column = "customer_id") =>
  withUser(ctx, async (tx) => (await tx.query(`select distinct ${column} as id from ${table}`)).rows.map((r) => r.id).sort());

describe("הפרדה בין סוכנויות", () => {
  test("לכל טבלה עם נתוני סוכנות יש הפרדה מופעלת וכפויה", async () => {
    const { rows } = await owner.query(`
      select c.relname, c.relrowsecurity and c.relforcerowsecurity as ok from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relname <> 'schema_migrations'`);
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.filter((r) => !r.ok)).toEqual([]);
  });

  test("אף תפקיד בסוכנות א לא רואה שורה של סוכנות ב, באף טבלה", async () => {
    const tables = (await owner.query(`select table_name from information_schema.columns
      where table_schema = 'public' and column_name = 'agency_id'`)).rows.map((r) => r.table_name as string);
    for (const ctx of Object.values(a.users)) {
      for (const table of tables) {
        const leaked = await withUser(ctx, async (tx) =>
          (await tx.query(`select agency_id from ${table} where agency_id is distinct from $1`, [a.id])).rowCount);
        expect(leaked, `${ctx.role} ${table}`).toBe(0);
      }
    }
  });

  test("גם תהליך הרקע רואה רק את הסוכנות שבהקשר", async () => {
    for (const table of ["customers", ...CASE_TABLES]) {
      const ids = await withWorker({ agencyId: a.id, actor: "system" }, async (tx) =>
        (await tx.query(`select distinct agency_id from ${table}`)).rows.map((r) => r.agency_id));
      expect(ids, table).toEqual([a.id]);
    }
  });

  test("בלי הקשר לא רואים כלום", async () => {
    expect(await seen({ userId: "", role: "" as never, agencyId: null }, "customers", "id")).toEqual([]);
  });

  test("אי אפשר לכתוב לסוכנות אחרת או להעביר אליה שורה", async () => {
    await expect(withUser(a.users.owner, (tx) =>
      tx.query("insert into customers (agency_id, full_name) values ($1, 'פולש')", [b.id]))).rejects.toThrow(/row-level security/);
    await expect(withUser(a.users.owner, (tx) =>
      tx.query("update customers set agency_id = $1 where id = $2", [b.id, a.customers[0]]))).rejects.toThrow();
    const updated = await withUser(a.users.owner, (tx) => tx.query("update customers set full_name = 'x' where id = $1", [b.customers[0]]));
    expect(updated.rowCount).toBe(0);
  });

  test("אי אפשר לקשר לקוח של סוכנות אחת לשורה של אחרת", async () => {
    await expect(owner.query("insert into consents (agency_id, customer_id, kind, scope, wording_version) values ($1, $2, 'policies', 'x', 'v1')",
      [a.id, b.customers[0]])).rejects.toThrow(/foreign key/);
  });

  test("תיק של סוכנות אחרת לא נפתח גם כשיודעים את המזהה", async () => {
    expect(await withUser(a.users.owner, (tx) => getCase(tx, b.customers[0]))).toBeNull();
  });
});

describe("הרשאות לפי תפקיד", () => {
  const expected = (): [keyof Agency["users"], string[], string[]][] => [
    ["owner", a.customers, a.customers],
    ["agent", [a.customers[0]], [a.customers[0]]],
    ["agent2", [a.customers[1]], [a.customers[1]]],
    ["referent", [a.customers[0]], [a.customers[0]]],
    ["billing", a.customers, []],
  ];

  test("כל תפקיד רואה רק את הלקוחות ואת תוכן התיקים שהוגדרו לו", async () => {
    for (const [name, contacts, cases] of expected()) {
      expect(await seen(a.users[name], "customers", "id"), name).toEqual([...contacts].sort());
      for (const table of CASE_TABLES) expect(await seen(a.users[name], table), `${name} ${table}`).toEqual([...cases].sort());
    }
  });

  test("גבייה מקבלת פרטי קשר ומצב תשלום, בלי שאר התיק", async () => {
    const c = await withUser(a.users.billing, (tx) => getCase(tx, a.customers[0]));
    expect(c?.customer).toMatchObject({ phone: "050-0000000", payment_status: "overdue" });
    expect(c?.full).toBeNull();
  });

  test("רק בעל הסוכנות מעביר לקוח בין סוכנים", async () => {
    const move = (ctx: UserContext) => withUser(ctx, (tx) =>
      tx.query("update customers set agent_id = $1 where id = $2", [a.users.agent2.userId, a.customers[0]]));
    await expect(move(a.users.agent)).rejects.toThrow(/owner may reassign/);
    await expect(move(a.users.referent)).rejects.toThrow(/owner may reassign/);
    expect((await move(a.users.billing)).rowCount).toBe(0);
  });

  test("סיסמאות וסודות אימות לא נגישים לאתר, ורק בעלים יוצר עובדים", async () => {
    for (const column of ["password_hash", "phone"]) {
      await expect(withUser(a.users.owner, (tx) => tx.query(`select ${column} from users`))).rejects.toThrow(/permission denied/);
    }
    for (const table of ["sessions", "user_invites", "login_codes"]) {
      await expect(withUser(a.users.owner, (tx) => tx.query(`select * from ${table}`))).rejects.toThrow(/permission denied/);
    }
    const add = (ctx: UserContext, role: string) => withUser(ctx, (tx) =>
      tx.query("insert into users (agency_id, email, full_name, role) values ($1, $2, 'x', $3)", [a.id, `${Math.random()}@example.test`, role]));
    await expect(add(a.users.agent, "owner")).rejects.toThrow(/row-level security/);
    await expect(add(a.users.owner, "platform_admin")).rejects.toThrow();
    await add(a.users.owner, "agent");
  });
});

describe("גישת מנהל מערכת", () => {
  test("אין גישה לתיק עד אישור הסוכנות, ואחרי הפקיעה היא נסגרת", async () => {
    const admin = { ...(await addUser("platform_admin", null)), agencyId: a.id };
    const customer = a.customers[1];
    expect(await withUser(admin, (tx) => listCustomers(tx))).toEqual([]);

    const grant = await withUser(admin, async (tx) => (await tx.query(
      "insert into access_grants (agency_id, customer_id, admin_id, reason) values ($1, $2, $3, 'בירור תקלה') returning id",
      [a.id, customer, admin.userId])).rows[0].id);
    const approve = (ctx: UserContext) => withUser(ctx, (tx) => tx.query(
      `update access_grants set status = 'approved', decided_by = $2, decided_at = now(), expires_at = now() + interval '4 hours' where id = $1`,
      [grant, ctx.userId]));
    expect((await approve(admin)).rowCount).toBe(0);
    expect((await approve(a.users.agent2)).rowCount).toBe(0);
    expect(await withUser(admin, (tx) => getCase(tx, customer))).toBeNull();

    expect((await approve(a.users.owner)).rowCount).toBe(1);
    expect((await withUser(admin, (tx) => getCase(tx, customer)))?.full).not.toBeNull();
    expect((await withUser(admin, (tx) => listCustomers(tx))).map((c) => c.id)).toEqual([customer]);
    await expect(withUser(admin, (tx) => tx.query("update findings set reason = 'x' where customer_id = $1", [customer]))).rejects.toThrow();
    expect((await owner.query("select from audit_log where action = 'view' and actor_user_id = $1 and customer_id = $2", [admin.userId, customer])).rowCount).toBe(1);

    await owner.query("update access_grants set expires_at = now() - interval '1 second' where id = $1", [grant]);
    expect(await withUser(admin, (tx) => getCase(tx, customer))).toBeNull();
  });
});
