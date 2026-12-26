import { beforeEach, describe, expect, test } from "vitest";
import { withUser, withWorker, workerPool, type UserContext } from "@/db/context";
import { enqueue } from "@/queue/queue";
import { JobError, runOnce, type Handler } from "@/queue/runner";
import { addUser, makeAgency, owner, type Agency } from "./support/fixtures";

let a: Agency, b: Agency;
beforeEach(async () => {
  await owner.query("delete from jobs");
  a = await makeAgency("תור א"); b = await makeAgency("תור ב");
});

const add = (agency: Agency, key: string, extra: object = {}) =>
  withWorker({ agencyId: agency.id, actor: "system" }, (tx) =>
    enqueue(tx, { agencyId: agency.id, kind: "t", payload: { key }, idempotencyKey: key, customerId: agency.customers[0], ...extra }));
const job = async (id: string) => (await owner.query("select * from jobs where id = $1", [id])).rows[0];
const due = (id: string) => owner.query("update jobs set run_at = now() where id = $1", [id]);
const claim = async () => (await workerPool().query("select * from app.job_claim(null, 60)")).rows[0];
const run = (t: Handler) => runOnce({ handlers: { t } });

describe("תור משימות", () => {
  test("אותה פעולה נכנסת פעם אחת, גם בבקשות מקבילות", async () => {
    const results = await Promise.all([1, 2, 3, 4].map(() => add(a, "same")));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect((await add(b, "same")).created).toBe(true);
  });

  test("פעולה אחת בכל רגע לכל סוכנות, וסוכנויות לא חוסמות זו את זו", async () => {
    await add(a, "1"); await add(a, "2"); await add(b, "1");
    const claimed = (await Promise.all([claim(), claim(), claim(), claim()])).filter(Boolean);
    expect(claimed.map((j) => j.agency_id).sort()).toEqual([a.id, b.id].sort());
  });

  test("ניסיונות חוזרים במרווחים גדלים, ואז רשימת הכשלים עם סיבה", async () => {
    const { id } = await add(a, "retry", { maxAttempts: 4 });
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      await run(async () => { throw new JobError("SURENSE_DOWN", "שורנס לא זמינה", false); });
      const j = await job(id);
      if (i < 3) { expect(j.status).toBe("queued"); waits.push(Math.round((j.run_at - Date.now()) / 60_000)); }
      expect(await run(async () => null)).toBe(false);
      await due(id);
    }
    expect(waits).toEqual([1, 4, 16]);
    expect(await job(id)).toMatchObject({ status: "failed", attempts: 4, reason_code: "SURENSE_DOWN", reason: "שורנס לא זמינה" });
  });

  test("תקלה זמנית לא מאבדת משימה", async () => {
    const { id } = await add(a, "flaky");
    let up = false;
    const flaky: Handler = async () => { if (!up) throw new JobError("SURENSE_DOWN", "שורנס לא זמינה", false); return { done: 1 }; };
    await run(flaky); await due(id); up = true; await run(flaky);
    expect(await job(id)).toMatchObject({ status: "succeeded", attempts: 2, result: { done: 1 }, reason: null });
  });

  test("תהליך שנפל באמצע: המשימה חוזרת לתור, והתהליך הישן לא יכול לסיים אותה", async () => {
    const { id } = await add(a, "crash");
    const old = await claim();
    await owner.query("update jobs set lease_until = now() - interval '1 second' where id = $1", [id]);
    expect(await claim()).toBeUndefined();
    expect(await job(id)).toMatchObject({ status: "queued", reason_code: "WORKER_LOST" });
    const late = await workerPool().query("select app.job_complete($1, $2, '{}') as ok", [id, old.lease_token]);
    expect(late.rows[0].ok).toBe(false);
    await due(id); await run(async () => null);
    expect((await job(id)).status).toBe("succeeded");
  });

  test("משימה ארוכה מחדשת את ההחזקה, ומי שאיבד אותה נעצר", async () => {
    const { id } = await add(a, "long");
    let aborted = false;
    await runOnce({ leaseSeconds: 1, handlers: { t: async (_, signal) => {
      await new Promise((r) => setTimeout(r, 1500));
      expect(await claim()).toBeUndefined();
      expect((await job(id)).status).toBe("running");
      await owner.query("update jobs set lease_token = gen_random_uuid() where id = $1", [id]);
      await new Promise((r) => signal.addEventListener("abort", r, { once: true }));
      aborted = true;
    } } });
    expect(aborted).toBe(true);
    expect((await job(id)).status).toBe("running");
  });

  test("עצירה שדורשת אדם לא חוזרת לבד, ושגיאה לא מוכרת לא חושפת תוכן", async () => {
    const stop = await add(a, "stop");
    await run(async () => { throw new JobError("ID_MISMATCH", "תעודת הזהות במסך שונה", true); });
    expect(await job(stop.id)).toMatchObject({ status: "failed", attempts: 1 });
    const odd = await add(b, "odd", { maxAttempts: 1 });
    await run(async () => { throw new TypeError("לקוח 123456789"); });
    expect(await job(odd.id)).toMatchObject({ status: "failed", reason_code: "UNEXPECTED", reason: "תקלה לא צפויה (TypeError)" });
  });

  test("רשימת הכשלים: מי רואה, מי מחליט, ומה מנהל המערכת מקבל", async () => {
    const { id } = await add(a, "decide");
    await run(async () => { throw new JobError("X", "סיבה", true); });
    const visible = (ctx: UserContext) => withUser(ctx, async (tx) => (await tx.query("select id from jobs")).rowCount);
    const decide = (ctx: UserContext, retry: boolean) => withUser(ctx, async (tx) =>
      (await tx.query("select app.job_decide($1, $2, 'טופל') as ok", [id, retry])).rows[0].ok);
    const admin = { ...(await addUser("platform_admin", null)), agencyId: a.id };

    expect(await Promise.all([a.users.owner, a.users.agent, a.users.referent].map(visible))).toEqual([1, 1, 1]);
    expect(await Promise.all([a.users.agent2, a.users.billing, b.users.owner, admin].map(visible))).toEqual([0, 0, 0, 0]);
    for (const ctx of [a.users.agent2, a.users.billing, b.users.owner, admin]) expect(await decide(ctx, true)).toBe(false);

    const list = await withUser(admin, async (tx) => (await tx.query("select * from app.jobs_for_admin()")).rows);
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty("payload");
    expect(await withUser(a.users.owner, async (tx) => (await tx.query("select * from app.jobs_for_admin()")).rowCount)).toBe(0);

    expect(await decide(a.users.agent, true)).toBe(true);
    expect(await job(id)).toMatchObject({ status: "queued", attempts: 0 });
    await run(async () => { throw new JobError("X", "סיבה", true); });
    expect(await decide(a.users.owner, false)).toBe(true);
    expect(await job(id)).toMatchObject({ status: "resolved", resolved_by: a.users.owner.userId });
  });

  test("תהליך של סוכנות אחת לא לוקח משימות של אחרת", async () => {
    await add(b, "b-only");
    expect(await runOnce({ agencyId: a.id, handlers: { t: async () => null } })).toBe(false);
    expect(await runOnce({ agencyId: b.id, handlers: { t: async () => null } })).toBe(true);
  });
});
