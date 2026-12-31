import { beforeEach, describe, expect, test } from "vitest";
import { decideFinding, getCase } from "@/cases/repository";
import { BRANCHES, getSettings, getWorklist, parseFilter, parseSettings, saveSettings, setWork, type BranchSettings, type Work } from "@/cases/worklist";
import { withUser, withWorker, type UserContext } from "@/db/context";
import { addUser, makeAgency, owner, type Agency } from "./support/fixtures";

let a: Agency, customer: string, finding: string;
beforeEach(async () => {
  a = await makeAgency("עבודה");
  customer = a.customers[0];
  finding = await findingOf(customer);
});

const findingOf = async (c: string) => (await owner.query("select id from findings where customer_id = $1", [c])).rows[0].id as string;
const row = async (id = finding) => (await owner.query("select * from findings where id = $1", [id])).rows[0];
const decide = async (ctx: UserContext, decision: "approved" | "rejected" = "approved", id = finding) => {
  const now = await row(id);
  return withUser(ctx, (tx) => decideFinding(tx, { id, customerId: now.customer_id, seenDecision: now.decision, seenAt: now.decided_at?.toISOString() ?? null, decision, reason: "נימוק סודי" }));
};
const configure = (patch: Partial<BranchSettings>, ctx = a.users.owner) => withUser(ctx, async (tx) =>
  saveSettings(tx, ctx, (await getSettings(tx)).map((s) => (s.branch === "personal" ? { ...s, ...patch } : s))));
const work = async (ctx: UserContext, to: Work, id = finding) => {
  const now = await row(id);
  return withUser(ctx, (tx) => setWork(tx, ctx, { id, seen: now.outcome ?? now.work_status, work: to }));
};
const list = (ctx: UserContext, params: Record<string, string> = {}) => withUser(ctx, (tx) => getWorklist(tx, ctx, parseFilter(params)));

describe("הקצאה", () => {
  test("בלי סוכן לתחום הממצא מגיע לסוכן המטפל, ורק אחרי אישור", async () => {
    expect((await row()).assigned_to).toBeNull();
    await decide(a.users.owner);
    expect(await row()).toMatchObject({ assigned_to: a.users.agent.userId, work_status: "new" });
  });

  test("סוכן התחום גובר על הסוכן המטפל, ומקבל גישה לתיק רק אז", async () => {
    await configure({ agent_id: a.users.agent2.userId });
    expect(await withUser(a.users.agent2, (tx) => getCase(tx, customer))).toBeNull();
    await decide(a.users.agent);
    expect((await row()).assigned_to).toBe(a.users.agent2.userId);
    expect((await withUser(a.users.agent2, (tx) => getCase(tx, customer)))?.full).not.toBeNull();
    // לקוח אחר, שאין בו ממצא שהוקצה לו, נשאר סגור.
    expect(await withUser(a.users.agent2, (tx) => getCase(tx, a.customers[2]))).toBeNull();
    // הסוכן המטפל לא מאבד את הלקוח שלו.
    expect((await withUser(a.users.agent, (tx) => getCase(tx, customer)))?.full).not.toBeNull();
  });

  test("החלפת סוכן התחום, דחייה והשבתה סוגרות את הגישה", async () => {
    const seen = async () => (await withUser(a.users.agent2, (tx) => getCase(tx, customer))) !== null;
    await configure({ agent_id: a.users.agent2.userId });
    await decide(a.users.agent);
    expect(await seen()).toBe(true);
    await configure({ agent_id: null });
    expect((await row()).assigned_to).toBe(a.users.agent.userId);
    expect(await seen()).toBe(false);

    await configure({ agent_id: a.users.agent2.userId });
    expect(await seen()).toBe(true);
    await decide(a.users.agent, "rejected");
    expect(await row()).toMatchObject({ assigned_to: null, work_status: "new" });
    expect(await seen()).toBe(false);

    await decide(a.users.agent);
    await withUser(a.users.owner, (tx) => tx.query("update users set status = 'disabled' where id = $1", [a.users.agent2.userId]));
    expect((await row()).assigned_to).toBe(a.users.agent.userId);
    expect(await seen()).toBe(false);
  });

  test("לקוח בלי סוכן מופיע אצל בעל הסוכנות, ועובר לסוכן כשמשייכים אותו", async () => {
    const id = await findingOf(a.customers[2]);
    await decide(a.users.owner, "approved", id);
    expect((await row(id)).assigned_to).toBeNull();
    expect((await list(a.users.owner, { agent: "none" })).rows.map((r) => r.id)).toEqual([id]);
    await withUser(a.users.owner, (tx) => tx.query("update customers set agent_id = $1 where id = $2", [a.users.agent.userId, a.customers[2]]));
    expect((await row(id)).assigned_to).toBe(a.users.agent.userId);
  });

  test("ממצא סגור נשאר אצל מי שטיפל בו, ובפתיחה מחדש עובר לפי ההגדרות", async () => {
    await decide(a.users.agent);
    await work(a.users.agent, "sold");
    await configure({ agent_id: a.users.agent2.userId, priority_duplicate: 1 });
    expect(await row()).toMatchObject({ assigned_to: a.users.agent.userId, priority: 3 });
    expect(await work(a.users.agent, "in_progress")).toBe(true);
    expect(await row()).toMatchObject({ assigned_to: a.users.agent2.userId, outcome: null, closed_at: null });
  });
});

describe("עדיפות והגדרות", () => {
  test("העדיפות חלה על ממצאים פתוחים וגם על חדשים", async () => {
    await configure({ priority_duplicate: 1, priority_price: 5 });
    expect((await row()).priority).toBe(1);
    const id = (await withWorker({ agencyId: a.id, actor: "system" }, (tx) => tx.query(
      "insert into findings (agency_id, customer_id, kind, branch, reason, source, priority) values ($1, $2, 'price', 'personal', 'x', 'x', 2) returning id", [a.id, customer]))).rows[0].id;
    expect((await row(id)).priority).toBe(5);
    expect((await list(a.users.owner, { view: "pending" })).rows.map((r) => r.priority)).toEqual([1, 1, 1, 5]);
  });

  test("רק בעל הסוכנות קורא ומשנה הגדרות, ורק לעובדים שלו", async () => {
    await configure({ priority_missing: 2 });
    const other = await makeAgency("אחרת");
    for (const ctx of [a.users.agent, a.users.referent, a.users.billing, other.users.owner]) {
      expect((await withUser(ctx, (tx) => tx.query("select from branch_settings"))).rowCount, ctx.role).toBe(0);
      expect((await withUser(ctx, (tx) => tx.query("update branch_settings set priority_missing = 1 where agency_id = $1", [a.id]))).rowCount).toBe(0);
      await expect(withUser(ctx, (tx) => tx.query("insert into branch_settings (agency_id, branch) values ($1, 'car')", [a.id]))).rejects.toThrow();
    }
    await expect(withWorker({ agencyId: a.id, actor: "system" }, (tx) => tx.query("select from branch_settings"))).rejects.toThrow(/permission denied/);
    expect(await configure({ agent_id: other.users.agent.userId })).toBe(false);
    expect(await configure({ agent_id: a.users.referent.userId })).toBe(false);
    await expect(withUser(a.users.owner, (tx) => tx.query("update branch_settings set agent_id = $1", [other.users.agent.userId]))).rejects.toThrow(/foreign key/);
  });

  test("טופס ההגדרות נבדק", () => {
    const form = new FormData();
    for (const b of BRANCHES) for (const [k, v] of [["agent_id", ""], ["priority_missing", "1"], ["priority_duplicate", "2"], ["priority_price", "5"]]) form.set(`${k}.${b}`, v);
    expect(parseSettings(form)?.[0]).toEqual({ branch: "car", agent_id: null, priority_missing: 1, priority_duplicate: 2, priority_price: 5 });
    form.set("priority_price.car", "6");
    expect(parseSettings(form)).toBeNull();
    expect(parseSettings(new FormData())).toBeNull();
  });
});

describe("טיפול ותוצאה", () => {
  test("מה נמצא, מה טופל ומה נמכר", async () => {
    expect((await list(a.users.owner)).counts).toMatchObject({ found: 3, pending: 3, open: 0 });
    for (const c of a.customers) await decide(a.users.owner, "approved", await findingOf(c));
    await work(a.users.owner, "in_progress", await findingOf(a.customers[1]));
    expect(await work(a.users.agent, "sold")).toBe(true);
    const { counts } = await list(a.users.owner);
    expect(counts).toEqual({ found: 3, pending: 0, open: 2, new: 1, in_progress: 1, closed: 1, sold: 1 });
    expect((await list(a.users.owner, { view: "sold" })).rows).toMatchObject([{ id: finding, work: "sold", agent_name: "בדיקה agent" }]);
    expect(Date.now() - (await row()).closed_at.getTime()).toBeLessThan(10_000);
    // סינון לפי תחום וסוכן
    expect((await list(a.users.owner, { branch: "car" })).counts.found).toBe(0);
    expect((await list(a.users.owner, { agent: a.users.agent2.userId })).rows).toHaveLength(1);
    expect((await list(a.users.owner, { view: "'; drop", branch: "x", agent: "x" })).rows).toHaveLength(2);
  });

  test("סוכן רואה רק את מה שהוקצה לו, גם אם ביקש סוכן אחר", async () => {
    await configure({ agent_id: a.users.agent2.userId });
    await decide(a.users.agent);
    expect((await list(a.users.agent, { agent: a.users.agent2.userId })).rows).toEqual([]);
    expect((await list(a.users.agent2)).rows.map((r) => r.id)).toEqual([finding]);
  });

  test("רק מי שהממצא אצלו או בעל הסוכנות מעדכנים", async () => {
    expect(await work(a.users.owner, "in_progress")).toBe(false); // עוד לא אושר
    const direct = (ctx: UserContext) => withUser(ctx, (tx) => tx.query("update findings set work_status = 'in_progress' where id = $1", [finding]));
    await expect(direct(a.users.owner)).rejects.toThrow(/may handle/);
    await configure({ agent_id: a.users.agent2.userId });
    await decide(a.users.agent);
    // הסוכן המטפל רואה את התיק, אבל הממצא אצל סוכן התחום.
    expect(await work(a.users.agent, "sold")).toBe(false);
    for (const ctx of [a.users.agent, a.users.referent]) await expect(direct(ctx), ctx.role).rejects.toThrow(/may handle/);
    const other = await makeAgency("אחרת");
    const admin = { ...(await addUser("platform_admin", null)), agencyId: a.id };
    for (const ctx of [a.users.billing, other.users.owner, admin]) expect((await direct(ctx)).rowCount, ctx.role).toBe(0);
    await expect(withWorker({ agencyId: a.id, actor: "model" }, (tx) => tx.query("update findings set work_status = 'in_progress' where id = $1", [finding]))).rejects.toThrow(/may handle/);
    expect(await work(a.users.agent2, "in_progress")).toBe(true);
  });

  test("אי אפשר לסגור בלי תוצאה, להקצות לעצמך או לשנות עדיפות", async () => {
    await decide(a.users.agent);
    const set = (sql: string) => withUser(a.users.owner, (tx) => tx.query(`update findings set ${sql} where id = $1`, [finding]));
    await expect(set("work_status = 'closed'")).rejects.toThrow(/findings_closed_outcome/);
    await expect(set("outcome = 'sold'")).rejects.toThrow(/findings_closed_outcome/);
    await expect(set(`assigned_to = '${a.users.agent2.userId}'`)).rejects.toThrow(/agency settings/);
    await expect(set("priority = 1")).rejects.toThrow(/agency settings/);
    await expect(withUser(a.users.owner, (tx) => tx.query("select app.reassign_findings($1, null, null)", [a.id]))).rejects.toThrow(/permission denied/);
  });

  test("לא דורסים מצב שלא ראו, ולא משנים החלטה על ממצא סגור", async () => {
    await decide(a.users.agent);
    await work(a.users.agent, "declined");
    expect(await withUser(a.users.owner, (tx) => setWork(tx, a.users.owner, { id: finding, seen: "new", work: "sold" }))).toBe(false);
    expect(await decide(a.users.owner, "rejected")).toBe(false);
    await expect(withUser(a.users.owner, (tx) => tx.query("update findings set decision = 'rejected', decision_reason = 'xx' where id = $1", [finding]))).rejects.toThrow(/reopened/);
    expect(await row()).toMatchObject({ decision: "approved", outcome: "declined" });
  });

  test("צפייה, הקצאה וטיפול נרשמים ביומן, בלי ערכים", async () => {
    await decide(a.users.agent);
    await work(a.users.agent, "sold");
    await list(a.users.agent, { view: "sold" });
    await configure({ priority_price: 1 });
    const log = (await owner.query("select * from audit_log where agency_id = $1 order by id", [a.id])).rows;
    const fields = log.filter((l) => l.entity === "findings" && l.entity_id === finding).flatMap((l) => l.details.fields);
    for (const f of ["assigned_to", "work_status", "outcome", "closed_at"]) expect(fields).toContain(f);
    expect(log.find((l) => l.action === "view_list")).toMatchObject({ entity: "findings", actor_user_id: a.users.agent.userId, details: { customer_ids: [customer] } });
    expect(log.some((l) => l.entity === "branch_settings" && l.actor_user_id === a.users.owner.userId)).toBe(true);
    expect(JSON.stringify(log)).not.toContain("סודי");
  });
});
