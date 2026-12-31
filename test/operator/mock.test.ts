import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { withWorker } from "@/db/context";
import { demoCustomers, startMockSurense } from "@/mock-surense/server";
import { Computer } from "@/operator/computer";
import { surenseHandlers } from "@/operator/handlers";
import { Surense } from "@/operator/surense";
import { enqueue } from "@/queue/queue";
import { runOnce } from "@/queue/runner";
import { makeAgency, owner, type Agency } from "../support/fixtures";
import { ScriptedAgent } from "../support/scripted-agent";
import { operatorContract } from "./contract";

let browser: Browser, mock: Awaited<ReturnType<typeof startMockSurense>>, computer: Computer, agent: ScriptedAgent;
beforeAll(async () => { browser = await chromium.launch(); mock = await startMockSurense(); });
afterAll(async () => { await browser.close(); await mock.close(); });

async function reset() {
  mock.state.customers = demoCustomers();
  mock.state.faults = {};
  await computer?.close();
  computer = await Computer.attach(await browser.newContext(), mock.url, { waitForIdle: false });
  agent = new ScriptedAgent(computer);
}
const customer = () => mock.state.customers[0];
const surense = (id = customer().idNumber, signal = new AbortController().signal) => new Surense(computer, agent, id, signal);

describe("בדיקות משותפות מול מסכי הדמה", () => {
  beforeAll(reset);
  operatorContract(() => ({ surense, missingId: "333333334" }));
});

describe("גבולות המפעיל", () => {
  beforeEach(reset);
  const write = () => surense().updateField({ field: "phone", value: "050-0000001" });

  test("תיק של לקוח אחר נפתח: נעצר לפני כתיבה", async () => {
    mock.state.faults = { wrongCustomer: true };
    await expect(write()).rejects.toMatchObject({ code: "ID_MISMATCH", permanent: true });
    expect(mock.state.customers).toEqual(demoCustomers());
  });

  test("חלון לא מוכר: נעצר", async () => {
    mock.state.faults = { popup: true };
    await expect(write()).rejects.toMatchObject({ code: "UNKNOWN_SCREEN", permanent: true });
  });

  test("שמירה שלא נקלטה מתגלה בקריאה החוזרת", async () => {
    mock.state.faults = { loseSaves: true };
    await expect(write()).rejects.toMatchObject({ code: "NOT_SAVED", permanent: true });
    await expect(surense().addNote("r1", "x")).rejects.toMatchObject({ code: "NOT_SAVED" });
    await expect(surense().signatureLink("maslaka")).rejects.toMatchObject({ code: "NOT_SAVED" });
  });

  test("שורנס לא זמינה או מנותקת: תקלה זמנית", async () => {
    mock.state.faults = { outage: true };
    await expect(write()).rejects.toMatchObject({ code: "SURENSE_DOWN", permanent: false });
    mock.state.faults = { loggedOut: true };
    await expect(write()).rejects.toMatchObject({ code: "LOGGED_OUT", permanent: false });
  });

  test("ערך או שדה שלא ברשימה לא נכתבים", async () => {
    for (const [field, value] of [["phone", "123"], ["birthDate", "31/02/1980"], ["birthDate", "01/01/2999"], ["name", "x"]]) {
      await expect(surense().updateField({ field: field as "phone", value })).rejects.toMatchObject({ code: "VALUE_NOT_ALLOWED" });
    }
  });

  test("דריסה רק כשהאישור מתאים לערך שבמסך", async () => {
    const replace = (approvedToReplace: string) => surense().updateField({ field: "birthDate", value: "04/03/1981", approvedToReplace });
    await expect(replace("01/01/2000")).rejects.toMatchObject({ code: "EXISTING_VALUE" });
    expect(await replace("03/04/1981")).toBe("written");
    expect(customer().birthDate).toBe("04/03/1981");
  });

  test("המודל ממלא ערך אחר או שדה נוסף: לא נשמר", async () => {
    agent.override.fill_field = (p) => p.fill("input[name=phone]", "050-9999999");
    await expect(write()).rejects.toMatchObject({ code: "FORM_MISMATCH" });
    agent.override.fill_field = async (p) => { await p.fill("input[name=phone]", "050-0000001"); await p.fill("input[name=birthDate]", ""); };
    await expect(write()).rejects.toMatchObject({ code: "FORM_MISMATCH" });
    expect(customer()).toEqual(demoCustomers()[0]);
  });

  test("המודל לוחץ שמירה לפני הבדיקה: הדפדפן חוסם", async () => {
    agent.override.fill_field = async (p) => { await p.fill("input[name=phone]", "050-9999999"); await p.click("button").catch(() => {}); };
    await expect(write()).rejects.toMatchObject({ code: "WRITE_BLOCKED" });
    expect(customer()).toEqual(demoCustomers()[0]);
  });

  test("אין יציאה מהאתר ואין בקשת מחיקה, גם בזמן כתיבה", async () => {
    const other = await startMockSurense();
    await computer.home();
    await computer.allowWrites(async () => {
      expect(await computer.page.evaluate(() => fetch("/c/1", { method: "DELETE" }).then(() => "sent", () => "blocked"))).toBe("blocked");
      await computer.page.goto(other.url).catch(() => {});
      expect(new URL(computer.page.url()).host).not.toBe(new URL(other.url).host);
    });
    await other.close();
  });

  test("עצירה באמצע לא ממשיכה לכתיבה", async () => {
    const stop = new AbortController();
    agent.override.fill_field = async (p) => { await p.fill("input[name=phone]", "050-0000001"); stop.abort(); };
    await expect(surense(undefined, stop.signal).updateField({ field: "phone", value: "050-0000001" })).rejects.toThrow();
    expect(customer().phone).toBe("");
  });
});

describe("מפעיל שורנס דרך התור", () => {
  let agency: Agency;
  beforeEach(async () => {
    await reset();
    await owner.query("delete from jobs");
    agency = await makeAgency("מפעיל");
    await owner.query("update customer_identity set id_number = $1 where customer_id = $2", [customer().idNumber, agency.customers[0]]);
  });
  const add = async (kind: string, payload: object) => (await withWorker({ agencyId: agency.id, actor: "system" }, (tx) =>
    enqueue(tx, { agencyId: agency.id, customerId: agency.customers[0], kind, payload, idempotencyKey: randomUUID() }))).id;
  const run = () => runOnce({ agencyId: agency.id, handlers: surenseHandlers({ computer, agent }) });
  const job = async (id: string) => (await owner.query("select * from jobs where id = $1", [id])).rows[0];
  const due = (id: string) => owner.query("update jobs set run_at = now() where id = $1", [id]);
  const phone = { field: "phone", value: "050-0000001" };

  test("תקלה בשורנס לא מאבדת משימה, וכל פעולה נרשמת כפעולת מודל", async () => {
    const id = await add("surense.update_field", phone);
    mock.state.faults = { outage: true };
    await run();
    expect(await job(id)).toMatchObject({ status: "queued", reason_code: "SURENSE_DOWN" });
    mock.state.faults = {};
    await due(id); await run();
    expect(await job(id)).toMatchObject({ status: "succeeded", attempts: 2, result: { outcome: "written" } });
    expect(customer().phone).toBe("050-0000001");

    const log = (await owner.query("select * from audit_log where job_id = $1 and entity = 'surense' order by id", [id])).rows;
    expect(log.map((r) => [r.actor_kind, r.details.phase, r.customer_id])).toEqual(
      ["started", "stopped", "started", "finished"].map((p) => ["model", p, agency.customers[0]]));
    expect(JSON.stringify(log)).not.toContain("0000001");
  });

  test("תהליך שנפל אחרי שהכתיבה הצליחה: הניסיון הבא מזהה ולא כותב שוב", async () => {
    const id = await add("surense.finding_status", { findingId: randomUUID(), kind: "duplicate", branch: "car", status: "sold" });
    await run();
    await owner.query("update jobs set status = 'queued', finished_at = null where id = $1", [id]);
    await run();
    expect(await job(id)).toMatchObject({ status: "succeeded", result: { outcome: "already_there" } });
    expect(customer().notes).toHaveLength(1);
  });

  test("אי-התאמה עוברת לרשימת הכשלים עם סיבה, בלי ניסיון נוסף", async () => {
    const id = await add("surense.update_field", phone);
    mock.state.faults = { wrongCustomer: true };
    await run();
    expect(await job(id)).toMatchObject({ status: "failed", attempts: 1, reason_code: "ID_MISMATCH" });
  });

  test("מעלה מסמך מהתיק, ורק אם הקובץ לא השתנה", async () => {
    process.env.DOCUMENTS_DIR = await mkdtemp(path.join(tmpdir(), "docs-"));
    const content = Buffer.from("קובץ מומצא");
    const doc = (await owner.query("insert into documents (agency_id, customer_id, kind, file_name, sha256) values ($1, $2, 'har_habituach', 'הר הביטוח.xlsx', $3) returning id",
      [agency.id, agency.customers[0], createHash("sha256").update(content).digest("hex")])).rows[0].id;
    const dir = path.join(process.env.DOCUMENTS_DIR, agency.id);
    await mkdir(dir);
    await writeFile(path.join(dir, doc), content);
    const ok = await add("surense.upload_document", { documentId: doc });
    await run();
    expect((await job(ok)).status).toBe("succeeded");
    expect(customer().documents[0]).toMatch(/^הר הביטוח-[0-9a-f]{8}\.xlsx$/);
    await writeFile(path.join(dir, doc), "אחר");
    const bad = await add("surense.upload_document", { documentId: doc });
    await run();
    expect(await job(bad)).toMatchObject({ status: "failed", reason_code: "BAD_DOCUMENT" });
  });

  test("הלקוח ביטל אחרי שהמשימה נכנסה לתור: נעצרת לפני שנפתח מסך, ועם סיבה", async () => {
    await withWorker({ agencyId: agency.id, actor: "system" }, (tx) => tx.query(
      "insert into consents (agency_id, customer_id, kind, scope, wording_version, status) values ($1, $2, 'maslaka', 'x', 'v1', 'revoked')", [agency.id, agency.customers[0]]));
    const read = await add("surense.read_case", {});
    await run();
    expect(await job(read)).toMatchObject({ status: "failed", attempts: 1, reason_code: "CONSENT_REVOKED" });
    expect(computer.page.url()).toBe("about:blank");
    // עדכון פרט לא מביא מידע חדש על הלקוח, ולכן ממשיך.
    const update = await add("surense.update_field", phone);
    await run();
    expect((await job(update)).status).toBe("succeeded");
  });

  test("משימה שלא ברשימה הסגורה לא מגיעה למסך", async () => {
    for (const [kind, payload] of [["surense.update_field", { field: "name", value: "x" }], ["surense.delete_customer", {}]] as const) {
      const id = await add(kind, payload);
      await run();
      expect((await job(id)).status).toBe("failed");
    }
    expect(computer.page.url()).toBe("about:blank");
  });
});
