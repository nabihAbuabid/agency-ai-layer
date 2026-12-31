import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test } from "vitest";
import { listSelfRevoked, markDoneInSurense, openOptOut, optOutToken, stopByCustomer } from "@/cases/opt-out";
import { getCase, REVOCABLE, revokeConsent } from "@/cases/repository";
import { withPublic, withUser, withWorker, type UserContext } from "@/db/context";
import { enqueue } from "@/queue/queue";
import { addUser, makeAgency, owner, type Agency } from "./support/fixtures";

let a: Agency, b: Agency, customer: string, token: string;
beforeEach(async () => {
  await owner.query("delete from jobs");
  a = await makeAgency("קישור א"); b = await makeAgency("קישור ב");
  customer = a.customers[0];
  token = (await withUser(a.users.agent, (tx) => optOutToken(tx, customer)))!;
});

const ALL = { messages: true, permissions: true }, MESSAGES = { messages: true, permissions: false }, PERMISSIONS = { messages: false, permissions: true };
const revoked = async (id = customer) => (await owner.query("select k from unnest($2::text[]) k where app.consent_revoked($1, k)", [id, REVOCABLE])).rows.map((r) => r.k).sort();
const send = () => withWorker({ agencyId: a.id, actor: "system" }, (tx) => tx.query(
  "insert into communications (agency_id, customer_id, channel, direction, body, status) values ($1, $2, 'sms', 'outbound', 'x', 'queued')", [a.id, customer]));
const states = async () => (await withUser(a.users.owner, (tx) => getCase(tx, customer)))!.full!.consent_states;
const waiting = (ctx: UserContext) => withUser(ctx, listSelfRevoked);
const rows = async () => (await owner.query("select kind, status, revoked_by, revoked_by_link from consents where customer_id = $1 and status <> 'pending' order by created_at, kind", [customer])).rows;

describe("הקישור האישי", () => {
  test("לכל לקוח קישור אחד קבוע, ורק מי שרואה את התיק המלא מקבל אותו", async () => {
    const again = await Promise.all([a.users.owner, a.users.agent, a.users.referent].map((ctx) => withUser(ctx, (tx) => optOutToken(tx, customer))));
    expect(again).toEqual([token, token, token]);
    const admin = { ...(await addUser("platform_admin", null)), agencyId: a.id };
    for (const ctx of [a.users.agent2, b.users.owner, admin]) expect(await withUser(ctx, (tx) => optOutToken(tx, customer))).toBeNull();
    await expect(withUser(a.users.billing, (tx) => optOutToken(tx, customer))).rejects.toThrow(/row-level security/);
    const other = await withUser(a.users.agent2, (tx) => optOutToken(tx, a.customers[1]));
    expect(other).toMatch(/^[0-9a-f]{32}$/);
    expect(other).not.toBe(token);
    // תהליך הרקע יצרף את אותו קישור להודעות.
    expect(await withWorker({ agencyId: a.id, actor: "system" }, (tx) => optOutToken(tx, customer))).toBe(token);
  });

  test("אי אפשר לבחור או לשנות כתובת, ומי שבלי כניסה לא קורא את הטבלה", async () => {
    await expect(withUser(a.users.owner, (tx) => tx.query("update optout_links set token = 'x' where customer_id = $1", [customer]))).rejects.toThrow(/permission denied/);
    await expect(withUser(a.users.owner, (tx) => tx.query("insert into optout_links (agency_id, customer_id, token) values ($1, $2, 'x')", [a.id, a.customers[2]]))).rejects.toThrow(/permission denied/);
    expect((await withPublic((tx) => tx.query("select * from optout_links"))).rowCount).toBe(0);
  });

  test("פתיחת הקישור לא מבטלת כלום, ומראה רק את שם הסוכנות ומה הופסק", async () => {
    expect(await openOptOut(token)).toEqual({ agency_name: "קישור א", messages_stopped: false, permissions_stopped: false });
    expect(await revoked()).toEqual([]);
  });

  test("קישור לא מוכר לא עושה כלום", async () => {
    for (const bad of ["", "x", `${token}0`, token.toUpperCase() === token ? "z" : token.toUpperCase(), "0".repeat(32)]) {
      expect(await openOptOut(bad)).toBeNull();
      expect(await stopByCustomer(bad, ALL)).toBe(false);
    }
    expect(await revoked()).toEqual([]);
  });
});

describe("ביטול בידי הלקוח", () => {
  test("הודעות והרשאות נעצרות בנפרד, ורק ללקוח של הקישור", async () => {
    await stopByCustomer(token, MESSAGES);
    expect(await revoked()).toEqual(["marketing"]);
    await expect(send()).rejects.toThrow(/asked not to receive/);
    expect(await openOptOut(token)).toMatchObject({ messages_stopped: true, permissions_stopped: false });
    await stopByCustomer(token, PERMISSIONS);
    expect(await revoked()).toEqual([...REVOCABLE].sort());
    expect(await openOptOut(token)).toMatchObject({ messages_stopped: true, permissions_stopped: true });
    for (const id of [a.customers[1], b.customers[0]]) expect(await revoked(id)).toEqual([]);
  });

  test("לחיצה כפולה נרשמת פעם אחת, ובלי עובד", async () => {
    await Promise.all([1, 2, 3].map(() => stopByCustomer(token, ALL)));
    const all = await rows();
    expect(all).toHaveLength(4);
    expect(all.every((r) => r.status === "revoked" && r.revoked_by === null && r.revoked_by_link)).toBe(true);
    const log = (await owner.query("select actor_kind, agency_id from audit_log where customer_id = $1 and entity = 'consents' and actor_kind = 'system' and details ->> 'status' = 'revoked'", [customer])).rows;
    expect(log).toHaveLength(4);
    expect(log.every((r) => r.agency_id === a.id)).toBe(true);
  });

  test("משימות בתור מבוטלות, ונספרות פעם אחת גם כשבוטלו כמה הרשאות יחד", async () => {
    for (const key of [randomUUID(), randomUUID()]) await withWorker({ agencyId: a.id, actor: "system" }, (tx) =>
      enqueue(tx, { agencyId: a.id, customerId: customer, kind: "surense.read_case", payload: {}, idempotencyKey: key }));
    await stopByCustomer(token, ALL);
    expect((await owner.query("select distinct status from jobs where customer_id = $1", [customer])).rows).toEqual([{ status: "cancelled" }]);
    expect((await states()).map((r) => r.stopped)).toEqual([2, 0, 0, 0]);
  });

  test("מה שעובד כבר ביטל נשאר רשום על שמו", async () => {
    await withUser(a.users.agent, (tx) => revokeConsent(tx, customer, "maslaka"));
    await stopByCustomer(token, PERMISSIONS);
    expect((await rows()).filter((r) => r.kind === "maslaka")).toEqual([{ kind: "maslaka", status: "revoked", revoked_by: a.users.agent.userId, revoked_by_link: false }]);
  });
});

describe("מי שמחזיק בקישור", () => {
  test("יכול רק לעצור: שליחה חוזרת, גם בלי לסמן כלום, לא מחזירה הודעות או הרשאות", async () => {
    await stopByCustomer(token, ALL);
    for (const what of [{ messages: false, permissions: false }, MESSAGES, PERMISSIONS]) await stopByCustomer(token, what);
    expect(await revoked()).toEqual([...REVOCABLE].sort());
    await expect(send()).rejects.toThrow(/asked not to receive/);
    // הפונקציות היחידות שהדף הציבורי יכול להפעיל על הקישור. פונקציה שמחזירה הודעות הייתה זמינה גם לעובד.
    const open = (await owner.query("select proname from pg_proc where pronamespace = 'app'::regnamespace and proname like 'optout%' order by 1")).rows;
    expect(open.map((r) => r.proname)).toEqual(["optout_open", "optout_stop"]);
  });

  test("עובד לא יכול לרשום ביטול כאילו הגיע מהקישור", async () => {
    await withUser(a.users.owner, (tx) => tx.query(
      "insert into consents (agency_id, customer_id, kind, scope, wording_version, status, revoked_by_link) values ($1, $2, 'marketing', 'x', 'x', 'revoked', true)", [a.id, customer]));
    expect((await rows()).at(-1)).toMatchObject({ revoked_by: a.users.owner.userId, revoked_by_link: false });
  });
});

describe("הודעה לסוכן לבטל גם בשורנס", () => {
  test("מופיעה רק אחרי שהלקוח ביטל הרשאה בעצמו, ורק למי שרואה את התיק", async () => {
    await stopByCustomer(token, MESSAGES);
    await withUser(a.users.agent2, (tx) => revokeConsent(tx, a.customers[1], "maslaka"));
    expect(await waiting(a.users.owner)).toEqual([]);
    await stopByCustomer(token, PERMISSIONS);
    for (const ctx of [a.users.owner, a.users.agent, a.users.referent]) expect((await waiting(ctx)).map((r) => r.customer_id)).toEqual([customer]);
    for (const ctx of [a.users.agent2, a.users.billing, b.users.owner]) expect(await waiting(ctx)).toEqual([]);
  });

  test("נעלמת אחרי סימון, ומי סימן ומתי נקבעים במסד", async () => {
    await stopByCustomer(token, PERMISSIONS);
    const [{ at }] = await waiting(a.users.agent);
    await withUser(a.users.agent, (tx) => markDoneInSurense(tx, customer, new Date(at.getTime() - 1000).toISOString()));
    expect(await waiting(a.users.agent)).toHaveLength(1);
    await withUser(a.users.agent2, (tx) => markDoneInSurense(tx, customer, at.toISOString()));
    expect(await waiting(a.users.agent)).toHaveLength(1);
    await withUser(a.users.agent, (tx) => markDoneInSurense(tx, customer, at.toISOString()));
    expect(await waiting(a.users.agent)).toEqual([]);
    expect((await states())[0]).toMatchObject({ state: "revoked", by_link: 1, surense_done_name: "בדיקה agent" });
    expect(await revoked()).toEqual(["har_habituach", "maslaka", "policies"]);
  });

  test("הסימון לא פותח דרך לשנות את הביטול עצמו", async () => {
    await stopByCustomer(token, PERMISSIONS);
    const set = (sql: string) => withUser(a.users.owner, (tx) => tx.query(`update consents set ${sql} where customer_id = $1 and status = 'revoked'`, [customer]));
    await expect(set("surense_done_at = now(), status = 'pending'")).rejects.toThrow(/cannot be changed/);
    await expect(set("surense_done_at = now(), revoked_at = '2020-01-01'")).rejects.toThrow(/cannot be changed/);
    await expect(set("surense_done_at = now(), kind = 'marketing'")).rejects.toThrow(/cannot be changed/);
    await set(`surense_done_at = '2020-01-01', surense_done_by = '${a.users.agent2.userId}'`);
    const done = (await owner.query("select distinct surense_done_by, surense_done_at > now() - interval '1 minute' as fresh from consents where customer_id = $1 and status = 'revoked'", [customer])).rows;
    expect(done).toEqual([{ surense_done_by: a.users.owner.userId, fresh: true }]);
    await expect(set("surense_done_at = null")).rejects.toThrow(/cannot be changed/);
  });

  test("מי שחתם שוב לא מופיע", async () => {
    await stopByCustomer(token, PERMISSIONS);
    for (const kind of ["har_habituach", "maslaka", "policies"]) await withWorker({ agencyId: a.id, actor: "system" }, (tx) => tx.query(
      "insert into consents (agency_id, customer_id, kind, scope, wording_version, status, signed_at) values ($1, $2, $3, 'הכול', 'v1', 'signed', now())", [a.id, customer, kind]));
    expect(await waiting(a.users.owner)).toEqual([]);
  });
});
