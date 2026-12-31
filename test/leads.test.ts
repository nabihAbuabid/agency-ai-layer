import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { withPublic, withUser, withWorker, type UserContext } from "@/db/context";
import { addIdFile, checkDetails, createLead, downloadIdFile, getLead, listLeads, normalizeId, openLink, saveFamily } from "@/leads/leads";
import { parseLink, saveLink, setLinkActive, getLink } from "@/links/links";
import { addUser, fakeId, makeAgency, owner, type Agency } from "./support/fixtures";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
let a: Agency, link: string, token: string, dir: string;
const key = () => randomBytes(32).toString("base64url");

async function makeLink(over: Record<string, string> = {}, off: string[] = []) {
  const data = new FormData();
  for (const [k, v] of Object.entries({ name: "הרצאה בחיפה", source: "הרצאה", lead_type: "פיננסים", lead_subtype: "פנסיה", manager_id: a.users.agent.userId, license_holder_id: a.users.owner.userId, maslaka_account: "חשבון", ...over })) data.set(k, v);
  for (const s of ["active", "proxy_maslaka", "proxy_har_habituach", "proxy_policies", "documents_step", "family_step", "auto_lead", "employer_field", "notes_field"]) if (!off.includes(s)) data.set(s, "on");
  const id = await withUser(a.users.owner, (tx) => saveLink(tx, a.users.owner, null, parseLink(data)));
  return { id, token: (await withUser(a.users.owner, (tx) => getLink(tx, id)))!.token };
}
beforeEach(async () => {
  a = await makeAgency("לידים");
  ({ id: link, token } = await makeLink());
  dir = await mkdtemp(path.join(tmpdir(), "lead-"));
  vi.stubEnv("DOCUMENTS_DIR", dir); vi.stubEnv("FILES_BUCKET", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const person = (over: Record<string, unknown> = {}) => ({
  full_name: "דנה מומצאת", id_number: fakeId(), birth_date: "1970-05-01", id_issue_date: "2015-03-02", gender: "female",
  phone: "050-1234567", email: "Dana@Example.test", employer: "חברה לדוגמה", notes: "", consent: true, ...over });
const list = (ctx: UserContext) => withUser(ctx, listLeads);
async function submit(over: Record<string, unknown> = {}, t = token) {
  const k = key();
  await createLead(t, k, person(over));
  return { key: k, id: (await owner.query("select id from leads order by created_at desc limit 1")).rows[0].id as string };
}

describe("הטופס הציבורי", () => {
  test("קישור פעיל מציג רק את שם הסוכנות ואת השלבים, וקישור מושבת או מומצא לא נפתח", async () => {
    expect(await openLink(token)).toEqual({ agency_name: "לידים", documents_step: true, family_step: true, employer_field: true, notes_field: true, auto_lead: true });
    await withUser(a.users.owner, (tx) => setLinkActive(tx, link, false));
    for (const t of [token, "aaaaaaaaaaaa", "", "' or 1=1 --"]) expect(await openLink(t)).toBeNull();
    await expect(submit()).rejects.toThrow("לא פעיל");
  });

  test("נפתח ליד עם המקור, הסוג והסוכן מהקישור, והטלפון והמייל מנורמלים", async () => {
    const { id } = await submit();
    const lead = (await withUser(a.users.owner, (tx) => getLead(tx, id)))!;
    expect(lead).toMatchObject({ full_name: "דנה מומצאת", source: "הרצאה", lead_type: "פיננסים", lead_subtype: "פנסיה", link_name: "הרצאה בחיפה", manager_name: "בדיקה agent",
      phone: "+972501234567", email: "dana@example.test", birth_date: "01.05.1970", employer: "חברה לדוגמה", notes: null, family: [], files: [] });
    // שינוי של הקישור לא משנה מאיפה הגיע ליד קיים.
    await owner.query("update marketing_links set source = 'אתר', name = 'שם אחר' where id = $1", [link]);
    expect((await list(a.users.owner))[0]).toMatchObject({ source: "הרצאה" });
  });

  test("פרטים חסרים או שגויים נדחים עם הסבר, ולא נפתח ליד", async () => {
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ full_name: " " }, /שם מלא/], [{ id_number: "123456789" }, /תעודת הזהות לא תקין/], [{ id_number: "000000000" }, /תעודת הזהות/], [{ id_number: undefined }, /תעודת זהות/],
      [{ birth_date: "" }, /הלידה לא תקין/], [{ birth_date: "2999-01-01" }, /הלידה לא תקין/], [{ birth_date: "1970-02-31" }, /הלידה לא תקין/], [{ id_issue_date: "1960-01-01" }, /לפני תאריך הלידה/],
      [{ gender: "" }, /מגדר/], [{ phone: "03-1234567" }, /נייד ישראלי/], [{ email: "dana" }, /המייל לא תקינה/], [{ notes: "א".repeat(1001) }, /עד 1000/], [{ consent: false }, /לאשר/],
    ];
    for (const [over, reason] of bad) await expect(submit(over), JSON.stringify(over).slice(0, 60)).rejects.toThrow(reason);
    await expect(createLead(token, "קצר", person())).rejects.toThrow("לא תקינה");
    await expect(createLead(token, key(), null)).rejects.toThrow("הבקשה לא תקינה");
    expect(await list(a.users.owner)).toEqual([]);
  });

  test("בדיקה מוקדמת מחזירה את אותן הודעות, ולא שומרת כלום", async () => {
    vi.stubEnv("DATABASE_APP_URL", "");
    expect(() => checkDetails(person({ id_number: "111111119" }))).toThrow("תעודת הזהות לא תקין");
    checkDetails(person());
  });

  test("ת\"ז קצרה מושלמת באפסים, וספרת ביקורת שגויה נדחית", () => {
    expect(normalizeId("111111118")).toBe("111111118");
    expect(normalizeId(" 22222222-6 ")).toBe("222222226");
    expect(normalizeId("18")).toBeNull();
    expect(normalizeId("111111119")).toBeNull();
    expect(normalizeId("11111111a")).toBeNull();
  });

  test("שליחה כפולה פותחת ליד אחד, ושדה שכבוי בקישור לא נשמר", async () => {
    const other = await makeLink({ name: "בלי שדות" }, ["employer_field", "notes_field"]);
    const k = key(), p = person({ notes: "הערה" });
    await Promise.all([createLead(other.token, k, p), createLead(other.token, k, p)]);
    const leads = await list(a.users.owner);
    expect(leads).toHaveLength(1);
    expect(await withUser(a.users.owner, (tx) => getLead(tx, leads[0].id))).toMatchObject({ employer: null, notes: null });
  });

  test("אחרי 300 לידים בשעה מאותו קישור השליחה נעצרת, וקישור אחר ממשיך לעבוד", async () => {
    await owner.query(`insert into leads (agency_id, link_id, source, manager_id, full_name, id_number, birth_date, id_issue_date, gender, phone, email, consent_version, key_hash)
      select $1, $2::uuid, 'x', $3, 'xx', '111111118', '1980-01-01', '2000-01-01', 'male', '+972500000000', 'x', 'x', encode(sha256(('l' || n || $2::uuid)::bytea), 'hex') from generate_series(1, 300) n`, [a.id, link, a.users.agent.userId]);
    await expect(submit()).rejects.toThrow("עומס");
    await submit({}, (await makeLink({ name: "אחר" })).token);
  });
});

describe("בני משפחה וצילום ת\"ז", () => {
  test("בני משפחה נשמרים, ושליחה חוזרת מחליפה את הקודמת", async () => {
    const { key: k, id } = await submit();
    const spouse = { relation: "spouse", full_name: "יוסי מומצא", birth_date: "1969-01-01", id_number: fakeId() }, child = { relation: "child", full_name: "נועה מומצאת", birth_date: "2010-01-01", id_number: "" };
    await saveFamily(k, [spouse]);
    await saveFamily(k, [child, spouse]);
    expect((await withUser(a.users.owner, (tx) => getLead(tx, id)))!.family).toMatchObject([{ relation: "spouse", id_number: spouse.id_number }, { relation: "child", id_number: null, birth_date: "01.01.2010" }]);
    await expect(saveFamily(k, [spouse, spouse])).rejects.toThrow("זוג אחת");
    await expect(saveFamily(k, [{ ...child, id_number: "123" }])).rejects.toThrow("תעודת הזהות");
    await expect(saveFamily(k, Array(16).fill(child))).rejects.toThrow("עד 15");
  });

  test("הצילום נשמר בתיקייה של הסוכנות, יורד רק למי שרואה את הליד, וההורדה נרשמת ביומן", async () => {
    const { key: k, id } = await submit();
    await addIdFile(k, "front", "ת\"ז של דנה.png", PNG);
    await addIdFile(k, "front", "שוב.png", PNG);
    const [file, ...rest] = (await withUser(a.users.agent, (tx) => getLead(tx, id)))!.files;
    expect(rest).toEqual([]);
    expect(await readFile(path.join(dir, a.id, file.id))).toEqual(PNG);
    expect((await downloadIdFile(a.users.agent, file.id)).content).toEqual(PNG);
    const other = await makeAgency("אחרת");
    for (const ctx of [a.users.agent2, a.users.referent, a.users.billing, other.users.owner]) await expect(downloadIdFile(ctx, file.id), ctx.role).rejects.toThrow("לא נמצא");
    const log = (await owner.query("select action, details from audit_log where entity = 'lead_files' and entity_id = $1 order by id", [file.id])).rows;
    expect(log.map((r) => r.action)).toEqual(["insert", "download"]);
    expect(JSON.stringify(log)).not.toContain("דנה");
  });

  test("קובץ לא מתאים נדחה, וכשהאחסון נכשל לא נשאר רישום", async () => {
    const { key: k, id } = await submit();
    for (const [name, content, reason] of [["a.exe", PNG, /אפשר לצרף/], ["a.pdf", PNG, /לא נפתח/], ["a.png", Buffer.alloc(0), /ריק/], ["a.png", Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]), /גדול/]] as const)
      await expect(addIdFile(k, "back", name, content)).rejects.toThrow(reason);
    for (const [n, v] of Object.entries({ BUCKET: "docs", ENDPOINT: "https://storage.example", ACCESS_KEY_ID: "key", SECRET_ACCESS_KEY: "s" })) vi.stubEnv(`FILES_${n}`, v);
    vi.stubGlobal("fetch", async () => new Response(null, { status: 403 }));
    await expect(addIdFile(k, "back", "a.png", PNG)).rejects.toThrow("status 403");
    expect((await withUser(a.users.owner, (tx) => getLead(tx, id)))!.files).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });

  test("מפתח מומצא, ישן או של שלב כבוי לא מאפשר להוסיף", async () => {
    const { key: k, id } = await submit();
    await expect(saveFamily(key(), [])).rejects.toThrow("יותר מדי זמן");
    await expect(addIdFile(key(), "front", "a.png", PNG)).rejects.toThrow("יותר מדי זמן");
    await owner.query("update leads set created_at = now() - interval '3 hours' where id = $1", [id]);
    await expect(saveFamily(k, [])).rejects.toThrow("יותר מדי זמן");
    const off = await makeLink({ name: "קצר" }, ["documents_step", "family_step"]);
    const { key: k2 } = await submit({}, off.token);
    await expect(saveFamily(k2, [])).rejects.toThrow();
    await expect(addIdFile(k2, "front", "a.png", PNG)).rejects.toThrow();
  });
});

describe("הרשאות", () => {
  test("בעל הסוכנות, המת\"ל והגורם המטפל רואים את הליד, ואף אחד אחר לא", async () => {
    const handled = await makeLink({ name: "עם מטפל", handler_id: a.users.referent.userId });
    const { id } = await submit({}, handled.token);
    const admin = { ...(await addUser("platform_admin", null)), agencyId: a.id }, other = await makeAgency("אחרת");
    for (const ctx of [a.users.owner, a.users.agent, a.users.referent]) {
      expect((await list(ctx)).map((l) => l.id), ctx.role).toEqual([id]);
      expect((await withUser(ctx, (tx) => getLead(tx, id)))?.manager_name).toBe("בדיקה agent");
    }
    for (const ctx of [a.users.agent2, a.users.billing, admin, other.users.owner]) {
      expect(await list(ctx), ctx.role).toEqual([]);
      expect(await withUser(ctx, (tx) => getLead(tx, id)), ctx.role).toBeNull();
      for (const table of ["lead_family", "lead_files"]) expect(await withUser(ctx, async (tx) => (await tx.query(`select id from ${table}`)).rows)).toEqual([]);
    }
  });

  test("האתר לא קורא לידים בלי עובד, ולא כותב ישירות לטבלאות", async () => {
    await submit();
    expect(await withPublic(async (tx) => (await tx.query("select id from leads")).rows)).toEqual([]);
    for (const sql of ["select key_hash from leads", "update leads set source = 'x'", "delete from leads", "insert into lead_family default values", "delete from lead_files", "select app.lead_by_key('x')"])
      await expect(withUser(a.users.owner, (tx) => tx.query(sql)), sql).rejects.toThrow(/permission denied/);
    await expect(withWorker({ agencyId: a.id, actor: "system" }, (tx) => tx.query("select id from leads"))).rejects.toThrow(/permission denied/);
  });

  test("פתיחת ליד וצפייה בו נרשמות ביומן, בלי הפרטים של הלקוח", async () => {
    const { id } = await submit();
    await withUser(a.users.agent, (tx) => getLead(tx, id));
    const log = (await owner.query("select action, actor_kind, actor_user_id, agency_id, details from audit_log where entity = 'leads' and entity_id = $1 order by id", [id])).rows;
    expect(log).toMatchObject([{ action: "insert", actor_kind: "system", agency_id: a.id }, { action: "view", actor_kind: "user", actor_user_id: a.users.agent.userId }]);
    expect(JSON.stringify(log)).not.toMatch(/דנה|972501234567/);
  });
});
