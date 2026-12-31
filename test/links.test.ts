import { beforeEach, describe, expect, test } from "vitest";
import { withUser, withWorker, type UserContext } from "@/db/context";
import { getLink, linkStaff, listLinks, parseLink, saveLink, setLinkActive, type LinkInput } from "@/links/links";
import { addUser, makeAgency, owner, type Agency } from "./support/fixtures";

let a: Agency, b: Agency;
beforeEach(async () => { a = await makeAgency("קישורים"); b = await makeAgency("אחרת"); });

const SWITCHES = ["active", "proxy_maslaka", "proxy_har_habituach", "proxy_policies", "documents_step", "family_step", "auto_lead", "employer_field", "notes_field"];
/** הטופס כמו שהדפדפן שולח אותו: מתג כבוי לא נשלח. */
function form(over: Record<string, string> = {}, off: string[] = []): FormData {
  const data = new FormData();
  const fields = { name: "הרצאה בחיפה", source: "הרצאה", manager_id: a.users.agent.userId, maslaka_account: "סוכנות לדוגמה", license_holder_id: a.users.owner.userId, lead_type: "", lead_subtype: "", handler_id: "", ...over };
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  for (const s of SWITCHES) if (!off.includes(s)) data.set(s, "on");
  return data;
}
const save = (ctx: UserContext, over: Partial<LinkInput> = {}, id: string | null = null) =>
  withUser(ctx, (tx) => saveLink(tx, ctx, id, { ...parseLink(form()), ...over }));
const list = (ctx: UserContext) => withUser(ctx, listLinks);

describe("הטופס", () => {
  test("כל המתגים דלוקים כברירת מחדל, ומתג כבוי נקרא ככבוי", () => {
    const on = parseLink(form());
    expect(SWITCHES.every((s) => on[s as keyof LinkInput] === true)).toBe(true);
    expect(on).toMatchObject({ lead_type: null, handler_id: null });
    expect(parseLink(form({}, ["family_step"]))).toMatchObject({ family_step: false, documents_step: true });
  });

  test("שדות חובה חסרים מקבלים הודעה ברורה בעברית", () => {
    expect(() => parseLink(new FormData())).toThrow("צריך לכתוב שם לקישור");
    expect(() => parseLink(form({ name: "  " }))).toThrow("צריך לכתוב שם לקישור");
    expect(() => parseLink(form({ source: "" }))).toThrow("צריך לבחור איפה מפרסמים");
    expect(() => parseLink(form({ manager_id: "" }))).toThrow('צריך לבחור מת"ל');
    expect(() => parseLink(form({ name: "א".repeat(81) }))).toThrow("עד 80 תווים");
  });

  test("חשבון מסלקה ובעל רישיון נדרשים רק כשייפוי הכוח שלהם דלוק", () => {
    expect(() => parseLink(form({ maslaka_account: "" }))).toThrow("חשבון מסלקה");
    expect(() => parseLink(form({ license_holder_id: "" }))).toThrow("בעל רישיון");
    expect(() => parseLink(form({ license_holder_id: "" }, ["proxy_policies"]))).toThrow("בעל רישיון");
    expect(parseLink(form({ maslaka_account: "", license_holder_id: "" }, ["proxy_maslaka", "proxy_har_habituach", "proxy_policies"])))
      .toMatchObject({ maslaka_account: null, license_holder_id: null });
  });
});

describe("סוג ליד", () => {
  test("הסוג המשני חייב להתאים לראשי, ושניהם לא חובה", () => {
    for (const [type, subtype] of [["ביטוח פרט", "בריאות"], ["פיננסים", "אכ\"ע"], ["ביטוח פרט", ""], ["תכנון פרישה", ""], ["בדיקת תיק", ""], ["", ""]])
      expect(parseLink(form({ lead_type: type, lead_subtype: subtype }))).toMatchObject({ lead_type: type || null, lead_subtype: subtype || null });
    for (const [type, subtype] of [["ביטוח פרט", "רכב"], ["", "רכב"], ["בדיקת תיק", "רכב"], ["סוג מומצא", ""], ["constructor", ""]])
      expect(() => parseLink(form({ lead_type: type, lead_subtype: subtype })), `${type} ${subtype}`).toThrow("סוג הליד המשני");
  });
});

describe("יצירה ועריכה", () => {
  test("לכל קישור נוצרת כתובת אקראית משלו, והוא נשמר עם כל השדות ועם מי שיצר אותו", async () => {
    const first = await save(a.users.owner, { lead_type: "פיננסים", lead_subtype: "פנסיה", handler_id: a.users.referent.userId, family_step: false });
    await save(a.users.owner, { name: "אינסטגרם", source: "אינסטגרם" });
    const links = await list(a.users.owner);
    expect(new Set(links.map((l) => l.token)).size).toBe(2);
    for (const l of links) expect(l.token).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(links.find((l) => l.id === first)).toMatchObject({
      name: "הרצאה בחיפה", source: "הרצאה", lead_type: "פיננסים", lead_subtype: "פנסיה", handler_id: a.users.referent.userId, family_step: false, documents_step: true, manager_name: "בדיקה agent" });
    expect((await owner.query("select created_by from marketing_links where id = $1", [first])).rows[0].created_by).toBe(a.users.owner.userId);
  });

  test("עריכה משנה את ההגדרות, אבל הכתובת שכבר פורסמה נשארת", async () => {
    const id = await save(a.users.owner);
    const before = (await withUser(a.users.owner, (tx) => getLink(tx, id)))!;
    await save(a.users.owner, { name: "הרצאה בתל אביב", documents_step: false }, id);
    expect(await withUser(a.users.owner, (tx) => getLink(tx, id))).toMatchObject({ name: "הרצאה בתל אביב", documents_step: false, token: before.token });
    await expect(withUser(a.users.owner, (tx) => tx.query("update marketing_links set token = 'aaaaaaaaaaaa'"))).rejects.toThrow(/permission denied/);
  });

  test("אותו שם לא נרשם פעמיים בסוכנות, אבל כן בסוכנות אחרת", async () => {
    await save(a.users.owner);
    await expect(save(a.users.owner, { name: " הרצאה בחיפה " })).rejects.toThrow("כבר יש בסוכנות קישור בשם הזה");
    await save(b.users.owner, { manager_id: b.users.owner.userId, license_holder_id: b.users.owner.userId });
  });

  test("השבתה והפעלה, בלי למחוק את הקישור", async () => {
    const id = await save(a.users.owner);
    expect(await withUser(a.users.owner, (tx) => setLinkActive(tx, id, false))).toBe(true);
    expect((await list(a.users.owner))[0].active).toBe(false);
    await expect(withUser(a.users.owner, (tx) => tx.query("delete from marketing_links"))).rejects.toThrow(/permission denied/);
  });

  test("אי אפשר לבחור עובד מסוכנות אחרת, רפרנט כבעל רישיון או עובד מושבת", async () => {
    await expect(save(a.users.owner, { manager_id: b.users.agent.userId })).rejects.toThrow('מת"ל');
    await expect(save(a.users.owner, { license_holder_id: a.users.referent.userId })).rejects.toThrow("בעל הרישיון");
    await expect(save(a.users.owner, { handler_id: a.users.billing.userId })).rejects.toThrow("הגורם המטפל");
    await expect(owner.query("insert into marketing_links (agency_id, token, name, source, manager_id, license_holder_id, maslaka_account, created_by) values ($1, 'aaaaaaaaaaaa', 'xx', 'xx', $2, $2, 'xx', $2)",
      [a.id, b.users.agent.userId])).rejects.toThrow(/foreign key/);
    const id = await save(a.users.owner);
    await owner.query("update users set status = 'disabled' where id = $1", [a.users.agent.userId]);
    await expect(save(a.users.owner, { name: "חדש" })).rejects.toThrow('מת"ל');
    // בקישור קיים אפשר לערוך שדות אחרים בלי להחליף קודם את העובד.
    await save(a.users.owner, { name: "שם מעודכן" }, id);
  });
});

describe("הרשאות", () => {
  test("בעל הסוכנות רואה הכול, סוכן רק קישורים שלו, ושאר התפקידים והסוכנויות לא רואים כלום", async () => {
    const mine = await save(a.users.owner);
    const other = await save(a.users.owner, { name: "של סוכן אחר", manager_id: a.users.agent2.userId });
    const admin = { ...(await addUser("platform_admin", null)), agencyId: a.id };
    expect((await list(a.users.owner)).map((l) => l.id).sort()).toEqual([mine, other].sort());
    expect((await list(a.users.agent)).map((l) => l.id)).toEqual([mine]);
    for (const ctx of [a.users.referent, a.users.billing, admin, b.users.owner]) {
      expect(await list(ctx), ctx.role).toEqual([]);
      expect(await withUser(ctx, (tx) => setLinkActive(tx, mine, false)), ctx.role).toBe(false);
    }
    expect(await withUser(a.users.agent, (tx) => setLinkActive(tx, other, false))).toBe(false);
    await expect(save(a.users.agent, {}, other)).rejects.toThrow("הקישור לא נמצא");
    await expect(withWorker({ agencyId: a.id, actor: "system" }, (tx) => tx.query("select from marketing_links"))).rejects.toThrow(/permission denied/);
  });

  test("סוכן יוצר קישור רק על שם עצמו, גם כשעוקפים את הטופס", async () => {
    await save(a.users.agent);
    expect((await withUser(a.users.agent, (tx) => linkStaff(tx, a.users.agent))).managers.map((m) => m.id)).toEqual([a.users.agent.userId]);
    await expect(save(a.users.agent, { name: "שני", manager_id: a.users.agent2.userId })).rejects.toThrow('מת"ל');
    const insert = (ctx: UserContext, manager: string, creator: string, agency = a.id) => withUser(ctx, (tx) => tx.query(
      "insert into marketing_links (agency_id, token, name, source, manager_id, license_holder_id, maslaka_account, created_by) values ($1, 'bbbbbbbbbbbb', 'ישיר', 'אתר', $2, $2, 'חשבון', $3)", [agency, manager, creator]));
    await expect(insert(a.users.agent, a.users.agent2.userId, a.users.agent.userId)).rejects.toThrow(/row-level security/);
    await expect(insert(a.users.agent, a.users.agent.userId, a.users.owner.userId)).rejects.toThrow(/row-level security/);
    await expect(insert(a.users.referent, a.users.agent.userId, a.users.referent.userId)).rejects.toThrow(/row-level security/);
    await expect(insert(a.users.owner, b.users.agent.userId, a.users.owner.userId, b.id)).rejects.toThrow(/row-level security/);
  });

  test("יצירה, שינוי והשבתה נרשמים ביומן, בלי הערכים", async () => {
    const id = await save(a.users.owner);
    await save(a.users.owner, { source: "מקור סודי" }, id);
    await withUser(a.users.owner, (tx) => setLinkActive(tx, id, false));
    const log = (await owner.query("select action, actor_user_id, details from audit_log where entity = 'marketing_links' and entity_id = $1 order by id", [id])).rows;
    expect(log.map((r) => r.action)).toEqual(["insert", "update", "update"]);
    expect(log[1].details.fields).toEqual(["source"]);
    expect(log[2].details.fields).toEqual(["active"]);
    expect(log.every((r) => r.actor_user_id === a.users.owner.userId)).toBe(true);
    expect(JSON.stringify(log)).not.toContain("סודי");
  });
});
