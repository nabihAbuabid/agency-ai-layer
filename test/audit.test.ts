import { beforeAll, describe, expect, test } from "vitest";
import { getCase, listCustomers } from "@/cases/repository";
import { audit, withUser, withWorker } from "@/db/context";
import { makeAgency, owner, type Agency } from "./support/fixtures";

let a: Agency, b: Agency;
beforeAll(async () => { a = await makeAgency("יומן"); b = await makeAgency("יומן אחר"); });
const last = async () => (await owner.query("select * from audit_log order by id desc limit 1")).rows[0];

describe("יומן פעולות", () => {
  test("צפייה ברשימה ובתיק נרשמות עם המשתמש, התיק והשעה", async () => {
    await withUser(a.users.agent, (tx) => listCustomers(tx));
    expect(await last()).toMatchObject({ action: "view_list", actor_user_id: a.users.agent.userId, details: { customer_ids: [a.customers[0]] } });
    await withUser(a.users.agent, (tx) => getCase(tx, a.customers[0]));
    const row = await last();
    expect(row).toMatchObject({ action: "view", actor_kind: "user", actor_user_id: a.users.agent.userId, customer_id: a.customers[0], agency_id: a.id });
    expect(Date.now() - row.at.getTime()).toBeLessThan(10_000);
  });

  test("כל שינוי נרשם מהמסד, עם שמות השדות ובלי הערכים", async () => {
    await withUser(a.users.agent, (tx) => tx.query("update customer_identity set id_issue_date = '2015-05-05' where customer_id = $1", [a.customers[0]]));
    const row = await last();
    expect(row).toMatchObject({ action: "update", entity: "customer_identity", customer_id: a.customers[0], details: { fields: ["id_issue_date"] } });
    expect(JSON.stringify(row)).not.toContain("2015");
  });

  test("שליחה נרשמת כשליחה", async () => {
    await withUser(a.users.agent, (tx) => tx.query("update communications set status = 'sent' where customer_id = $1", [a.customers[0]]));
    expect(await last()).toMatchObject({ action: "send", entity: "communications", customer_id: a.customers[0] });
  });

  test("פעולות של המודל מסומנות בנפרד, והאתר לא יכול להתחזות אליו", async () => {
    const touch = "update customers set email = $1 where id = $2";
    await withWorker({ agencyId: a.id, actor: "model" }, (tx) => tx.query(touch, ["1@example.test", a.customers[0]]));
    expect(await last()).toMatchObject({ actor_kind: "model", actor_user_id: null });
    await withWorker({ agencyId: a.id, actor: "system" }, (tx) => tx.query(touch, ["2@example.test", a.customers[0]]));
    expect(await last()).toMatchObject({ actor_kind: "system" });
    await withUser(a.users.agent, async (tx) => {
      await tx.query("select set_config('app.actor', 'model', true)");
      await tx.query(touch, ["3@example.test", a.customers[0]]);
    });
    expect(await last()).toMatchObject({ actor_kind: "user", actor_user_id: a.users.agent.userId });
  });

  test("פעולה שבוטלה לא משאירה רישום כאילו קרתה", async () => {
    const before = await last();
    await expect(withUser(a.users.owner, async (tx) => {
      await tx.query("update customers set email = 'x@example.test' where id = $1", [a.customers[0]]);
      throw new Error("ביטול");
    })).rejects.toThrow("ביטול");
    expect((await last()).id).toBe(before.id);
  });

  test("אף אחד לא עורך או מוחק רשומה, גם לא בעל המסד", async () => {
    for (const sql of ["update audit_log set action = 'x'", "delete from audit_log", "truncate audit_log"]) {
      await expect(owner.query(sql), sql).rejects.toThrow(/append-only/);
      await expect(withUser(a.users.owner, (tx) => tx.query(sql)), sql).rejects.toThrow(/permission denied/);
      await expect(withWorker({ agencyId: a.id, actor: "system" }, (tx) => tx.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
    await expect(withUser(a.users.owner, (tx) =>
      tx.query("insert into audit_log (actor_kind, action, entity) values ('user', 'x', 'x')"))).rejects.toThrow(/permission denied/);
  });

  test("רק בעל הסוכנות ומנהל המערכת קוראים את היומן, וכל אחד בסוכנות אחת", async () => {
    await withUser(b.users.owner, (tx) => audit(tx, { action: "view", entity: "test" }));
    const count = (ctx: Parameters<typeof withUser>[0]) => withUser(ctx, async (tx) => (await tx.query("select agency_id from audit_log")).rows);
    expect((await count(a.users.owner)).every((r) => r.agency_id === a.id)).toBe(true);
    for (const name of ["agent", "referent", "billing"] as const) expect(await count(a.users[name])).toEqual([]);
  });
});
