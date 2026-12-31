import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test } from "vitest";
import { getCase, listMissing, REVOCABLE, revokeConsent } from "@/cases/repository";
import { withUser, withWorker, type UserContext } from "@/db/context";
import { surenseJobs } from "@/operator/handlers";
import { enqueue } from "@/queue/queue";
import { addUser, makeAgency, owner, type Agency } from "./support/fixtures";

type Kind = (typeof REVOCABLE)[number];
let a: Agency, b: Agency, customer: string;
beforeEach(async () => {
  await owner.query("delete from jobs");
  a = await makeAgency("הסכמות א"); b = await makeAgency("הסכמות ב");
  customer = a.customers[0];
});

const revoke = (ctx: UserContext, kind: Kind, id = customer) => withUser(ctx, (tx) => revokeConsent(tx, id, kind));
const worker = <T>(fn: Parameters<typeof withWorker<T>>[1]) => withWorker({ agencyId: a.id, actor: "system" }, fn);
const sign = (kind: Kind, at = "now()", id = customer) => worker((tx) => tx.query(
  `insert into consents (agency_id, customer_id, kind, scope, wording_version, status, signed_at) values ($1, $2, $3, 'הכול', 'v1', 'signed', ${at})`, [a.id, id, kind]));
const add = async (kind: string, payload: object = {}, key: string = randomUUID(), id = customer) => worker((tx) =>
  enqueue(tx, { agencyId: a.id, customerId: id, kind, payload, idempotencyKey: key }));
const status = async (id: string) => (await owner.query("select status from jobs where id = $1", [id])).rows[0].status;
const blocked = (kind: string, payload: object = {}, id = customer) => worker(async (tx) =>
  (await tx.query("select app.job_blocked($1, $2, $3) as x", [kind, id, JSON.stringify(payload)])).rows[0].x);
const message = (state: string, channel = "whatsapp", id = customer) => worker(async (tx) => (await tx.query(
  "insert into communications (agency_id, customer_id, channel, direction, body, status) values ($1, $2, $3, 'outbound', 'בדיקה', $4) returning id", [a.id, id, channel, state])).rows[0].id as string);
const messageStatus = async (id: string) => (await owner.query("select status from communications where id = $1", [id])).rows[0].status;
const state = async (kind: Kind, ctx = a.users.owner) => (await withUser(ctx, (tx) => getCase(tx, customer)))!.full!.consent_states.find((r) => r.kind === kind)!;

describe("ביטול הרשאה", () => {
  test("נחסם מיד, רק ללקוח שביטל, ורק חתימה שאחרי הביטול פותחת שוב", async () => {
    await sign("maslaka", "now() - interval '1 day'");
    expect(await blocked("surense.read_case")).toBe(false);
    expect(await revoke(a.users.agent, "maslaka")).toBe(true);
    expect(await blocked("surense.read_case")).toBe(true);
    expect(await blocked("surense.read_case", {}, a.customers[1])).toBe(false);
    // חתימה ישנה שנרשמה באיחור.
    await sign("maslaka", "now() - interval '1 hour'");
    expect(await blocked("surense.read_case")).toBe(true);
    expect((await state("maslaka")).state).toBe("revoked");
    expect((await withUser(a.users.agent, (tx) => listMissing(tx, "maslaka", "chat"))).rows.map((r) => r.customer_id)).toContain(customer);
    await sign("maslaka");
    expect(await blocked("surense.read_case")).toBe(false);
    expect((await state("maslaka")).state).toBe("signed");
  });

  test("גם לקוח שעוד לא נרשמה לו הסכמה יכול לבטל, ולחיצה כפולה נרשמת פעם אחת", async () => {
    await Promise.all([revoke(a.users.agent, "har_habituach"), revoke(a.users.owner, "har_habituach"), revoke(a.users.referent, "har_habituach")]);
    expect((await owner.query("select from consents where customer_id = $1 and kind = 'har_habituach'", [customer])).rowCount).toBe(1);
    expect(await blocked("surense.read_case")).toBe(true);
  });

  test("משימות שמחכות בתור מבוטלות, ומה שלא מביא מידע ממשיך", async () => {
    const doc = async (kind: string) => (await owner.query("insert into documents (agency_id, customer_id, kind, file_name, sha256) values ($1, $2, $3, 'x.pdf', $4) returning id",
      [a.id, customer, kind, randomUUID().replaceAll("-", "").repeat(2)])).rows[0].id;
    const upload = async (kind: string) => (await add("surense.upload_document", { documentId: await doc(kind) })).id;
    const read = (await add("surense.read_case", {}, "read")).id, mine = await upload("maslaka"), link = (await add("surense.signature_link", { consent: "maslaka" })).id;
    // מזהה באותיות גדולות הוא אותו מסמך, ולכן גם הוא נחסם.
    const upper = { documentId: (await doc("maslaka")).toUpperCase() }, shouted = (await add("surense.upload_document", upper)).id;
    const stays = [await upload("policy"), await upload("id_card"), (await add("surense.signature_link", { consent: "policies" })).id,
      (await add("surense.update_field", { field: "phone", value: "050-0000001" })).id, (await add("surense.read_case", {}, "other", a.customers[1])).id];
    // משימה שנכשלה זמנית ומחכה לניסיון נוסף היא עדיין בתור.
    const retry = (await add("surense.read_case")).id;
    await owner.query("update jobs set reason_code = 'SURENSE_DOWN', reason = 'x', run_at = now() + interval '1 hour' where id = $1", [retry]);

    await revoke(a.users.agent, "maslaka");
    expect(await Promise.all([read, mine, link, retry, shouted].map(status))).toEqual(Array(5).fill("cancelled"));
    expect(await Promise.all(stays.map(status))).toEqual(Array(5).fill("queued"));
    expect((await state("maslaka")).stopped).toBe(5);
    expect(await blocked("surense.upload_document", upper)).toBe(true);
    // אחרי חתימה חדשה אותה פעולה נכנסת שוב לתור.
    await sign("maslaka");
    expect((await add("surense.read_case", {}, "read")).created).toBe(true);
  });

  test("מי ביטל ומתי נקבעים במסד ונרשמים ביומן", async () => {
    await add("surense.read_case");
    await withUser(a.users.agent, async (tx) => {
      await tx.query("insert into consents (agency_id, customer_id, kind, scope, wording_version, status, revoked_at, revoked_by) values ($1, $2, 'maslaka', 'x', 'v1', 'revoked', '2020-01-01', $3)",
        [a.id, customer, a.users.owner.userId]);
      await tx.query("update customers set phone = '050-0000009' where id = $1", [customer]);
    });
    const row = (await owner.query("select revoked_by, revoked_at from consents where customer_id = $1 and kind = 'maslaka'", [customer])).rows[0];
    expect(row.revoked_by).toBe(a.users.agent.userId);
    expect(Date.now() - row.revoked_at).toBeLessThan(60_000);
    const log = (await owner.query("select action, entity, actor_user_id, job_id from audit_log where customer_id = $1 and actor_user_id is not null order by id", [customer])).rows;
    expect(log.map((r) => [r.action, r.entity])).toEqual([["insert", "consents"], ["job_cancelled", "jobs"], ["update", "customers"]]);
    expect(log.every((r) => r.actor_user_id === a.users.agent.userId)).toBe(true);
    expect(log.map((r) => r.job_id !== null)).toEqual([false, true, false]);
    expect(await state("maslaka")).toMatchObject({ state: "revoked", revoked_by_name: "בדיקה agent" });
  });

  test("אי אפשר לעקוף ביטול: לא לשנות אותו, לא לחתום במקום הלקוח ולא להעביר חתימה", async () => {
    await revoke(a.users.owner, "policies");
    await sign("maslaka");
    const as = (sql: string) => withUser(a.users.owner, (tx) => tx.query(sql, [customer]));
    await expect(as("update consents set status = 'signed', signed_at = now() where customer_id = $1 and kind = 'policies'")).rejects.toThrow(/revoked consent cannot be changed/);
    await expect(as("update consents set revoked_at = '2020-01-01' where customer_id = $1 and kind = 'policies'")).rejects.toThrow(/revoked consent cannot be changed/);
    await expect(worker((tx) => tx.query("update consents set status = 'pending' where customer_id = $1 and kind = 'policies'", [customer]))).rejects.toThrow(/revoked consent cannot be changed/);
    await expect(as(`insert into consents (agency_id, customer_id, kind, scope, wording_version, status, signed_at)
      select agency_id, id, 'policies', 'x', 'v1', 'signed', now() from customers where id = $1`)).rejects.toThrow(/only by the background process/);
    await expect(worker((tx) => tx.query("update consents set kind = 'policies' where customer_id = $1 and kind = 'maslaka'", [customer]))).rejects.toThrow(/cannot move/);
    await expect(as("delete from consents where customer_id = $1")).rejects.toThrow(/permission denied/);
    expect(await blocked("surense.read_case")).toBe(true);
  });

  test("מבטל רק מי שרואה את התיק המלא", async () => {
    const admin = { ...(await addUser("platform_admin", null)), agencyId: a.id };
    for (const ctx of [a.users.agent2, a.users.billing, b.users.owner, admin]) expect(await revoke(ctx, "maslaka"), ctx.role).toBe(false);
    await owner.query(`insert into access_grants (agency_id, customer_id, admin_id, reason, status, decided_by, decided_at, expires_at)
      values ($1, $2, $3, 'בדיקת תקלה', 'approved', $4, now(), now() + interval '1 hour')`, [a.id, customer, admin.userId, a.users.owner.userId]);
    await expect(revoke(admin, "maslaka").then((ok) => { if (!ok) throw new Error("row-level security"); })).rejects.toThrow(/row-level security/);
    expect(await blocked("surense.read_case")).toBe(false);
    for (const [ctx, kind] of [[a.users.owner, "maslaka"], [a.users.agent, "policies"], [a.users.referent, "marketing"]] as const) expect(await revoke(ctx, kind)).toBe(true);
  });

  test("לכל סוג משימה הוחלט על איזו הרשאה היא נשענת", async () => {
    for (const kind of Object.keys(surenseJobs)) expect(await blocked(kind), kind).toBe(false);
    expect(await blocked("surense.something_new")).toBeNull();
  });
});

describe("הסרה מדיוור", () => {
  test("הודעות שבתור מבוטלות, ושום הודעה חדשה לא נכנסת לתור ולא נשלחת", async () => {
    const queued = await message("queued"), draft = await message("draft"), sent = await message("sent"), call = await message("queued", "phone"), other = await message("queued", "sms", a.customers[1]);
    await revoke(a.users.agent, "marketing");
    expect(await Promise.all([queued, draft, sent, call, other].map(messageStatus))).toEqual(["cancelled", "draft", "sent", "queued", "queued"]);

    for (const channel of ["whatsapp", "sms", "email"]) for (const s of ["queued", "sent"]) await expect(message(s, channel)).rejects.toThrow(/asked not to receive/);
    const set = (id: string, sql: string) => worker((tx) => tx.query(`update communications set ${sql} where id = $1`, [id]));
    await expect(set(draft, "status = 'queued'")).rejects.toThrow(/asked not to receive/);
    await expect(set(queued, "status = 'sent'")).rejects.toThrow(/asked not to receive/);
    await expect(set(call, "channel = 'sms'")).rejects.toThrow(/asked not to receive/);
    await message("draft"); await message("sent", "phone"); await message("queued", "sms", a.customers[1]);
  });

  test("הסרה מדיוור לא מבטלת הרשאות, וביטול הרשאה לא עוצר הודעות", async () => {
    const read = (await add("surense.read_case")).id;
    await revoke(a.users.agent, "marketing");
    expect(await status(read)).toBe("queued");
    expect(await blocked("surense.read_case")).toBe(false);
    await revoke(b.users.owner, "maslaka", b.customers[0]);
    await withWorker({ agencyId: b.id, actor: "system" }, (tx) => tx.query(
      "insert into communications (agency_id, customer_id, channel, direction, body, status) values ($1, $2, 'sms', 'outbound', 'x', 'queued')", [b.id, b.customers[0]]));
  });
});
