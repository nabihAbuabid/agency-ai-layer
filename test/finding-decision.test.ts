import { beforeEach, describe, expect, test } from "vitest";
import { decideFinding, getCase, type Decision } from "@/cases/repository";
import { withUser, withWorker, type UserContext } from "@/db/context";
import { addUser, makeAgency, owner, type Agency } from "./support/fixtures";

let a: Agency, customer: string, finding: string;
beforeEach(async () => {
  a = await makeAgency("ממצאים");
  customer = a.customers[0];
  finding = (await owner.query("select id from findings where customer_id = $1", [customer])).rows[0].id;
});

const row = async () => (await owner.query("select * from findings where id = $1", [finding])).rows[0];
const decide = async (ctx: UserContext, decision: Decision, reason: string | null = null) => {
  const now = await row();
  return withUser(ctx, (tx) => decideFinding(tx, {
    id: finding, customerId: customer, seenDecision: now.decision, seenAt: now.decided_at?.toISOString() ?? null, decision, reason,
  }));
};

describe("החלטה על ממצא", () => {
  test("סוכן מאשר בלי נימוק, ונשמר מי החליט ומתי", async () => {
    expect(await decide(a.users.agent, "approved")).toBe(true);
    const saved = await row();
    expect(saved).toMatchObject({ decision: "approved", decision_reason: null, decided_by: a.users.agent.userId });
    expect(Date.now() - saved.decided_at.getTime()).toBeLessThan(10_000);
    const shown = (await withUser(a.users.agent, (tx) => getCase(tx, customer)))!.full!.findings[0];
    expect(shown).toMatchObject({ decision: "approved", decided_by_name: "בדיקה agent" });
  });

  test("דחייה נשמרת עם נימוק, ובלעדיו נדחית במסד", async () => {
    for (const empty of [null, "", "   "]) await expect(decide(a.users.agent, "rejected", empty)).rejects.toThrow(/findings_rejection_reason/);
    expect((await row()).decision).toBe("pending");
    expect(await decide(a.users.owner, "rejected", "הלקוח רוצה את שתיהן")).toBe(true);
    expect(await row()).toMatchObject({ decision: "rejected", decision_reason: "הלקוח רוצה את שתיהן", decided_by: a.users.owner.userId });
  });

  test("רפרנט, גבייה, סוכן אחר, סוכנות אחרת ומנהל מערכת לא מחליטים", async () => {
    await expect(decide(a.users.referent, "approved")).rejects.toThrow(/may decide/);
    const other = await makeAgency("אחרת");
    const admin = { ...(await addUser("platform_admin", null)), agencyId: a.id };
    for (const ctx of [a.users.billing, a.users.agent2, other.users.owner, admin]) expect(await decide(ctx, "approved"), ctx.role).toBe(false);
    await owner.query(`insert into access_grants (agency_id, customer_id, admin_id, reason, status, decided_by, decided_at, expires_at)
      values ($1, $2, $3, 'בירור תקלה', 'approved', $4, now(), now() + interval '1 hour')`, [a.id, customer, admin.userId, a.users.owner.userId]);
    await expect(decide(admin, "approved")).rejects.toThrow();
    expect((await row()).decision).toBe("pending");
  });

  test("גם המודל ותהליך הרקע לא מחליטים, וממצא חדש תמיד ממתין", async () => {
    for (const actor of ["model", "system"] as const) {
      await expect(withWorker({ agencyId: a.id, actor }, (tx) => tx.query(
        "update findings set decision = 'approved', decided_by = $2, decided_at = now() where id = $1", [finding, a.users.agent.userId]))).rejects.toThrow(/may decide/);
      await expect(withWorker({ agencyId: a.id, actor }, (tx) => tx.query(
        `insert into findings (agency_id, customer_id, kind, branch, reason, source, decision, decided_by, decided_at)
         values ($1, $2, 'price', 'car', 'x', 'x', 'approved', $3, now())`, [a.id, customer, a.users.agent.userId]))).rejects.toThrow(/must wait/);
    }
  });

  test("אי אפשר להחליט בשם אדם אחר או למחוק החלטה", async () => {
    await withUser(a.users.agent, (tx) => tx.query(
      "update findings set decision = 'approved', decided_by = $2, decided_at = '2020-01-01' where id = $1", [finding, a.users.owner.userId]));
    const saved = await row();
    expect(saved.decided_by).toBe(a.users.agent.userId);
    expect(saved.decided_at.getFullYear()).toBeGreaterThan(2020);
    await expect(withUser(a.users.agent, (tx) => tx.query("update findings set decision = 'pending' where id = $1", [finding]))).rejects.toThrow(/not removed/);
  });

  test("אפשר לשנות החלטה, אבל לא לדרוס החלטה שלא ראו", async () => {
    await decide(a.users.agent, "approved");
    const stale = { id: finding, customerId: customer, seenDecision: "pending", seenAt: null, decision: "rejected" as const, reason: "ישן" };
    expect(await withUser(a.users.owner, (tx) => decideFinding(tx, stale))).toBe(false);
    expect(await decide(a.users.owner, "rejected", "נבדק שוב")).toBe(true);
    expect(await row()).toMatchObject({ decision: "rejected", decided_by: a.users.owner.userId });
  });

  test("ההחלטה נרשמת ביומן, בלי הנימוק עצמו", async () => {
    await decide(a.users.agent, "rejected", "נימוק סודי");
    const log = (await owner.query("select * from audit_log where entity = 'findings' and entity_id = $1 order by id desc limit 1", [finding])).rows[0];
    expect(log).toMatchObject({ action: "update", actor_user_id: a.users.agent.userId, customer_id: customer });
    expect(log.details.fields).toContain("decision");
    expect(JSON.stringify(log)).not.toContain("סודי");
  });
});

describe("אין פנייה ללקוח על ממצא בלי אישור", () => {
  const draft = async (about = finding, to = customer) => withUser(a.users.owner, async (tx) => (await tx.query(
    `insert into communications (agency_id, customer_id, finding_id, channel, direction, body)
     values ($1, $2, $3, 'whatsapp', 'outbound', 'בדיקה') returning id`, [a.id, to, about])).rows[0].id as string);
  const move = (id: string, status: string) => withWorker({ agencyId: a.id, actor: "system" }, (tx) =>
    tx.query("update communications set status = $2 where id = $1", [id, status]));

  test("ממצא שממתין או נדחה חוסם, וממצא שאושר משחרר", async () => {
    const id = await draft();
    for (const status of ["queued", "sent"]) await expect(move(id, status)).rejects.toThrow(/not approved/);
    await decide(a.users.agent, "rejected", "לא רלוונטי");
    await expect(move(id, "sent")).rejects.toThrow(/not approved/);
    await decide(a.users.agent, "approved");
    await move(id, "queued");
    await move(id, "sent");
    expect((await owner.query("select status from communications where id = $1", [id])).rows[0].status).toBe("sent");
  });

  test("סוכן ששינה את דעתו עוצר פנייה שכבר בתור", async () => {
    await decide(a.users.agent, "approved");
    const id = await draft();
    await move(id, "queued");
    await decide(a.users.agent, "rejected", "טעות");
    await expect(move(id, "sent")).rejects.toThrow(/not approved/);
  });

  test("אי אפשר לעקוף בניתוק מהממצא או בממצא של לקוח אחר", async () => {
    const id = await draft();
    await expect(withWorker({ agencyId: a.id, actor: "system" }, (tx) =>
      tx.query("update communications set finding_id = null, status = 'sent' where id = $1", [id]))).rejects.toThrow(/another finding/);
    await expect(draft(finding, a.customers[1])).rejects.toThrow(/foreign key/);
  });
});
