import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getCase } from "@/cases/repository";
import { withUser, type UserContext } from "@/db/context";
import { cleanName, downloadDocument, removeDocument, uploadDocument } from "@/documents/documents";
import { MAX_BYTES, type UploadKind } from "@/documents/kinds";
import { addUser, makeAgency, owner, type Agency } from "./support/fixtures";

const XLSX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("תוכן מומצא")]);
let a: Agency, customer: string, dir: string;

beforeEach(async () => {
  a = await makeAgency("מסמכים");
  customer = a.customers[0];
  dir = await mkdtemp(path.join(tmpdir(), "files-"));
  vi.stubEnv("DOCUMENTS_DIR", dir);
  vi.stubEnv("FILES_BUCKET", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const upload = (ctx: UserContext, over: Partial<{ customerId: string; kind: UploadKind; name: string; content: Buffer }> = {}) =>
  uploadDocument(ctx, { customerId: customer, kind: "har_habituach", name: "ביטוחים.xlsx", content: XLSX, ...over });
const uploaded = async () => (await owner.query("select * from documents where agency_id = $1 and file_name <> 'x.pdf'", [a.id])).rows;

describe("העלאת מסמך", () => {
  test("בעל סוכנות, סוכן ורפרנט מעלים ומורידים, והקובץ נשמר בתיקייה של הסוכנות", async () => {
    for (const [i, name] of (["owner", "agent", "referent"] as const).entries()) {
      const content = Buffer.concat([XLSX, Buffer.from([i])]);
      const id = await upload(a.users[name], { content });
      expect(await readFile(path.join(dir, a.id, id))).toEqual(content);
      expect(await downloadDocument(a.users[name], id)).toEqual({ name: "ביטוחים.xlsx", content });
    }
    expect(await uploaded()).toHaveLength(3);
  });

  test("גבייה, סוכן אחר, סוכנות אחרת ומנהל מערכת לא מעלים ולא מורידים", async () => {
    const id = await upload(a.users.owner);
    const other = await makeAgency("אחרת");
    const admin = { ...(await addUser("platform_admin", null)), agencyId: a.id };
    for (const ctx of [a.users.billing, a.users.agent2, other.users.owner, admin]) {
      await expect(upload(ctx, { content: Buffer.concat([XLSX, Buffer.from("2")]) }), ctx.role).rejects.toThrow("התיק לא נמצא");
      await expect(downloadDocument(ctx, id), ctx.role).rejects.toThrow("המסמך לא נמצא");
    }
    await owner.query(`insert into access_grants (agency_id, customer_id, admin_id, reason, status, decided_by, decided_at, expires_at)
      values ($1, $2, $3, 'בירור תקלה', 'approved', $4, now(), now() + interval '1 hour')`, [a.id, customer, admin.userId, a.users.owner.userId]);
    await expect(upload(admin, { content: Buffer.concat([XLSX, Buffer.from("3")]) })).rejects.toThrow(/row-level security/);
    expect(await uploaded()).toHaveLength(1);
    expect(await readdir(path.join(dir, a.id))).toEqual([id]);
  });

  test("סיומת לא מותרת, תוכן שלא מתאים, קובץ ריק וקובץ גדול נחסמים", async () => {
    const bad: [Parameters<typeof upload>[1], RegExp][] = [
      [{ name: "a.exe" }, /אפשר להעלות רק/], [{ name: "a" }, /אפשר להעלות רק/], [{ name: "a.xlsx.exe" }, /אפשר להעלות רק/],
      [{ name: "a.pdf" }, /אפשר להעלות רק \.xlsx, \.xls/], [{ kind: "policy", name: "a.xlsx" }, /אפשר להעלות רק \.pdf/],
      [{ content: Buffer.from("MZ תוכנה") }, /לא מתאים לסיומת/], [{ kind: "policy", name: "a.pdf" }, /לא מתאים לסיומת/],
      [{ content: Buffer.alloc(0) }, /ריק/], [{ content: Buffer.concat([XLSX, Buffer.alloc(MAX_BYTES)]) }, /גדול/],
    ];
    for (const [over, reason] of bad) await expect(upload(a.users.agent, over), JSON.stringify(over?.name)).rejects.toThrow(reason);
    expect(await uploaded()).toEqual([]);
  });

  test("כל סוגי הקבצים המותרים נקלטים", async () => {
    const good: [UploadKind, string, Buffer][] = [
      ["har_habituach", "a.XLS", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])], ["maslaka", "a.zip", XLSX],
      ["maslaka", "a.xml", Buffer.from("\uFEFF<?xml version='1.0'?><a/>")], ["maslaka", "b.xml", Buffer.from("\uFEFF<a>ב</a>", "utf16le")],
      ["policy", "a.pdf", Buffer.from("%PDF-1.7")], ["id_card", "a.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
      ["signed_consent", "a.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    ];
    for (const [kind, name, content] of good) await upload(a.users.agent, { kind, name, content });
    expect((await uploaded()).map((d) => d.read_status)).toEqual(good.map(() => "pending"));
  });

  test("אותו קובץ לא נשמר פעמיים באותו תיק, אבל כן בתיק אחר", async () => {
    await upload(a.users.owner);
    await expect(upload(a.users.owner, { name: "שם אחר.xlsx" })).rejects.toThrow("כבר נמצא בתיק");
    await upload(a.users.owner, { customerId: a.customers[1] });
    expect(await uploaded()).toHaveLength(2);
  });

  test("בתיק מופיע מי העלה, ואי אפשר לרשום עובד אחר או לשנות מסמך שנקלט", async () => {
    const id = await upload(a.users.referent);
    const shown = (await withUser(a.users.owner, (tx) => getCase(tx, customer)))!.full!.documents;
    expect(shown.find((d) => d.id === id)).toMatchObject({ uploaded_by_name: "בדיקה referent" });
    expect(shown.find((d) => d.file_name === "x.pdf")).toMatchObject({ uploaded_by_name: null });
    await expect(withUser(a.users.agent, (tx) => tx.query(
      "insert into documents (agency_id, customer_id, kind, file_name, sha256, uploaded_by) values ($1, $2, 'policy', 'a.pdf', $3, $4)",
      [a.id, customer, "1".repeat(64), a.users.owner.userId]))).rejects.toThrow(/row-level security/);
    await expect(withUser(a.users.agent, (tx) => tx.query("update documents set uploaded_by = $1", [a.users.owner.userId]))).rejects.toThrow(/permission denied/);
  });

  test("שם הקובץ מנוקה מנתיב ומתווים נסתרים", () => {
    expect(cleanName("C:\\תיקייה\\דוח.xlsx")).toBe("דוח.xlsx");
    expect(cleanName("../../דוח.xlsx")).toBe("דוח.xlsx");
    expect(cleanName("דוח\u202Excel\n.exe")).toBe("דוחxcel.exe");
    const long = cleanName(`${"א".repeat(400)}.xlsx`);
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long.endsWith(".xlsx")).toBe(true);
  });

  test("ההעלאה וההורדה נרשמות ביומן, בלי שם הקובץ", async () => {
    const id = await upload(a.users.agent, { name: "דוח של ישראלה.xlsx" });
    await downloadDocument(a.users.agent, id);
    const log = (await owner.query("select action, actor_user_id, customer_id, details from audit_log where entity = 'documents' and entity_id = $1 order by id", [id])).rows;
    expect(log.map((r) => r.action)).toEqual(["insert", "download"]);
    for (const r of log) expect(r).toMatchObject({ actor_user_id: a.users.agent.userId, customer_id: customer });
    expect(JSON.stringify(log)).not.toContain("ישראלה");
  });

  test("קובץ שהשתנה או נעלם מהאחסון לא מורד", async () => {
    const id = await upload(a.users.agent);
    await writeFile(path.join(dir, a.id, id), "משהו אחר");
    await expect(downloadDocument(a.users.agent, id)).rejects.toThrow("השתנה");
    vi.stubEnv("DOCUMENTS_DIR", await mkdtemp(path.join(tmpdir(), "empty-")));
    await expect(downloadDocument(a.users.agent, id)).rejects.toThrow("לא נמצא באחסון");
  });
});

describe("מחיקת מסמך", () => {
  const remove = (ctx: UserContext, id: string, customerId = customer) => removeDocument(ctx, { id, customerId });

  test("בעל סוכנות, סוכן ורפרנט מוחקים גם את הרישום וגם את הקובץ, והמחיקה נרשמת ביומן", async () => {
    for (const name of ["owner", "agent", "referent"] as const) {
      const id = await upload(a.users[name]);
      await remove(a.users[name], id);
      expect(await uploaded()).toEqual([]);
      expect(await readdir(path.join(dir, a.id))).toEqual([]);
      const log = (await owner.query("select * from audit_log where entity = 'documents' and entity_id = $1 order by id desc limit 1", [id])).rows[0];
      expect(log).toMatchObject({ action: "delete", actor_user_id: a.users[name].userId, customer_id: customer });
      await expect(remove(a.users[name], id)).rejects.toThrow("לא נמצא");
    }
  });

  test("גבייה, סוכן אחר, סוכנות אחרת ומנהל מערכת עם גישה מאושרת לא מוחקים", async () => {
    const id = await upload(a.users.owner);
    const other = await makeAgency("אחרת");
    const admin = { ...(await addUser("platform_admin", null)), agencyId: a.id };
    await owner.query(`insert into access_grants (agency_id, customer_id, admin_id, reason, status, decided_by, decided_at, expires_at)
      values ($1, $2, $3, 'בירור תקלה', 'approved', $4, now(), now() + interval '1 hour')`, [a.id, customer, admin.userId, a.users.owner.userId]);
    for (const ctx of [a.users.billing, a.users.agent2, other.users.owner, admin]) await expect(remove(ctx, id), ctx.role).rejects.toThrow("לא נמצא");
    await expect(remove(a.users.owner, id, a.customers[1])).rejects.toThrow("לא נמצא");
    expect(await uploaded()).toHaveLength(1);
    expect(await readdir(path.join(dir, a.id))).toEqual([id]);
  });

  test("הרשאה חתומה נמחקת רק בידי בעל הסוכנות", async () => {
    const id = await upload(a.users.agent, { kind: "signed_consent", name: "הרשאה.pdf", content: Buffer.from("%PDF-1.7") });
    for (const name of ["agent", "referent"] as const) await expect(remove(a.users[name], id)).rejects.toThrow("רק בעל הסוכנות");
    for (const ctx of [a.users.billing, a.users.agent2]) await expect(remove(ctx, id)).rejects.toThrow("לא נמצא");
    expect(await readdir(path.join(dir, a.id))).toEqual([id]);
    await remove(a.users.owner, id);
    expect(await uploaded()).toEqual([]);
  });

  test("מסמך שפוליסה נקראה ממנו לא נמחק", async () => {
    const id = await upload(a.users.owner);
    await owner.query("update policies set source_document_id = $1 where customer_id = $2", [id, customer]);
    await expect(remove(a.users.owner, id)).rejects.toThrow("פוליסה שנקראה ממנו");
    expect(await uploaded()).toHaveLength(1);
  });
});

describe("אחסון בדלי", () => {
  let files: Map<string, Buffer>, requests: Request[], status: number, busy: number;
  beforeEach(() => {
    files = new Map(); requests = []; status = 200; busy = 0;
    for (const [k, v] of Object.entries({ BUCKET: "docs", ENDPOINT: "https://storage.example", ACCESS_KEY_ID: "key", SECRET_ACCESS_KEY: "secret-value" })) vi.stubEnv(`FILES_${k}`, v);
    vi.stubGlobal("fetch", async (input: Request | string, init?: RequestInit) => {
      const req = new Request(input, init);
      requests.push(req);
      // כמו הדלי האמיתי: Next.js שולח תוכן של אובייקט Request בלי אורך, והדלי דוחה אותו.
      if (input instanceof Request && input.body) return new Response(null, { status: 411 });
      if (busy-- > 0) return new Response(null, { status: 503 });
      if (status !== 200) return new Response(null, { status });
      if (req.method === "PUT") files.set(req.url, Buffer.from(await req.arrayBuffer()));
      if (req.method === "DELETE") files.delete(req.url);
      const found = files.get(req.url);
      return req.method === "GET" ? new Response(found && new Uint8Array(found), { status: found ? 200 : 404 }) : new Response(null);
    });
  });

  test("הקובץ נשמר תחת הפרויקט והסוכנות, בבקשה חתומה, ובלי שם הקובץ בכתובת", async () => {
    const id = await upload(a.users.agent);
    expect([...files.keys()]).toEqual([`https://docs.storage.example/agency-ai-layer/${a.id}/${id}`]);
    expect(requests[0].headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=key\//);
    expect(JSON.stringify([...requests[0].headers])).not.toContain("secret-value");
    expect((await downloadDocument(a.users.agent, id)).content).toEqual(XLSX);
    expect(await readdir(dir)).toEqual([]);
  });

  test("עומס זמני באחסון מנוסה שוב, ותקלה שנמשכת נעצרת אחרי שלושה ניסיונות", async () => {
    busy = 2;
    const id = await upload(a.users.agent);
    expect(requests).toHaveLength(3);
    expect((await downloadDocument(a.users.agent, id)).content).toEqual(XLSX);
    requests = []; busy = 3;
    await expect(downloadDocument(a.users.agent, id)).rejects.toThrow("status 503");
    expect(requests).toHaveLength(3);
  });

  test("כשהאחסון דוחה את הקובץ לא נשאר רישום בתיק", async () => {
    status = 403;
    await expect(upload(a.users.agent)).rejects.toThrow("status 403");
    expect(await uploaded()).toEqual([]);
  });

  test("תקלה באחסון לא מוצגת כקובץ חסר", async () => {
    const id = await upload(a.users.agent);
    status = 403;
    await expect(downloadDocument(a.users.agent, id)).rejects.toThrow("status 403");
    await expect(removeDocument(a.users.agent, { id, customerId: customer })).rejects.toThrow("status 403");
    expect(await uploaded()).toHaveLength(1);
    status = 200;
    await removeDocument(a.users.agent, { id, customerId: customer });
    expect(files.size).toBe(0);
  });
});

test("בייצור בלי דלי ההעלאה מסורבת, כי הדיסק של השרת נמחק", async () => {
  vi.stubEnv("NODE_ENV", "production");
  await expect(upload(a.users.agent)).rejects.toThrow("FILES_BUCKET is required");
  expect(await uploaded()).toEqual([]);
});
