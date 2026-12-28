import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { finishJoin, finishLogin, inviteUser, logout, openInvite, resendJoinCode, resendLoginCode, sessionUser, startJoin, startLogin } from "@/auth/service";
import { hashToken } from "@/auth/crypto";
import { sendEmail } from "@/auth/email";
import { sendSms } from "@/auth/sms";
import { withUser, type UserContext } from "@/db/context";
import { addUser, makeAgency, owner, type Agency } from "./support/fixtures";

vi.mock("@/auth/email", () => ({ sendEmail: vi.fn() }));
vi.mock("@/auth/sms", () => ({ sendSms: vi.fn() }));
const mail = vi.mocked(sendEmail), sms = vi.mocked(sendSms);

const PASSWORD = "סיסמה-ארוכה-לבדיקה";
const PHONE = "050-0000001";
const E164 = "+972500000001";
let a: Agency, b: Agency;
beforeAll(async () => { a = await makeAgency("כניסה"); b = await makeAgency("אחרת"); });
beforeEach(() => { mail.mockReset(); sms.mockReset(); });
afterEach(() => { vi.unstubAllEnvs(); });

/** הקוד מהמייל האחרון שנשלח. */
const lastCode = () => /\d{6}/.exec(mail.mock.lastCall![2])![0];
const wrong = (code: string) => (code === "111111" ? "222222" : "111111");

async function invited() {
  const user = await addUser("agent", a.id);
  const token = await inviteUser(a.users.owner, user.userId);
  return { user, token, email: (await openInvite(token))!.email };
}

async function enrolled() {
  const x = await invited();
  expect(await startJoin(x.token, PHONE, PASSWORD)).toBe("ok");
  expect(await finishJoin(x.token, lastCode())).toBe("ok");
  return x;
}

async function challenge(email: string) {
  const start = await startLogin(email, PHONE, PASSWORD);
  if (start.result !== "ok") throw new Error(start.result);
  return start.challenge;
}

async function signIn(email: string) {
  const done = await finishLogin(await challenge(email), lastCode());
  if (done.result !== "ok") throw new Error(done.result);
  return done.session;
}

describe("הצטרפות עם טלפון", () => {
  test("הקוד נשלח למייל המוגדר, והחשבון נפתח רק אחרי אימות", async () => {
    const { user, token, email } = await invited();
    expect(await startJoin(token, PHONE, PASSWORD)).toBe("ok");
    expect(mail).toHaveBeenCalledExactlyOnceWith(email, expect.any(String), expect.stringMatching(/\d{6}/));
    expect(await openInvite(token)).toMatchObject({ phone: E164 });
    expect(await startLogin(email, PHONE, PASSWORD)).toEqual({ result: "denied" });
    const code = lastCode();
    expect(await finishJoin(token, wrong(code))).toBe("code");
    expect(await finishJoin(token, code)).toBe("ok");
    expect(await openInvite(token)).toBeNull();
    expect((await owner.query("select status, phone from users where id = $1", [user.userId])).rows[0]).toEqual({ status: "active", phone: E164 });
  });

  test("טלפון לא תקין, סיסמה קצרה וקישור שפג לא שולחים קוד", async () => {
    const { user, token } = await invited();
    for (const phone of ["", "03-1234567", "050-123", "+1 202 555 0100"]) expect(await startJoin(token, phone, PASSWORD)).toBe("phone");
    expect(await startJoin(token, PHONE, "קצר")).toBe("weak");
    await owner.query("update user_invites set expires_at = now() where user_id = $1", [user.userId]);
    expect(await startJoin(token, PHONE, PASSWORD)).toBe("expired");
    expect(mail).not.toHaveBeenCalled();
  });

  test("תיקון הטלפון מחליף את הקוד ואת המספר שנשמר", async () => {
    const { user, token } = await invited();
    await startJoin(token, "052-0000009", PASSWORD);
    const first = lastCode();
    await startJoin(token, PHONE, PASSWORD);
    if (first !== lastCode()) expect(await finishJoin(token, first)).toBe("code");
    expect(await finishJoin(token, lastCode())).toBe("ok");
    expect((await owner.query("select phone from users where id = $1", [user.userId])).rows[0].phone).toBe(E164);
  });

  test("קוד הצטרפות פג, מתבטל אחרי חמישה ניסיונות, ואפשר לבקש חדש", async () => {
    const { user, token } = await invited();
    await startJoin(token, PHONE, PASSWORD);
    await owner.query("update user_invites set code_expires_at = now() where user_id = $1", [user.userId]);
    expect(await finishJoin(token, lastCode())).toBe("code_expired");
    expect(await resendJoinCode(token)).toBe("ok");
    const code = lastCode();
    for (let i = 0; i < 5; i++) expect(await finishJoin(token, wrong(code))).toBe("code");
    expect(await finishJoin(token, code)).toBe("code_expired");
    expect(await resendJoinCode(token)).toBe("ok");
    expect(await finishJoin(token, lastCode())).toBe("ok");
  });
});

describe("כניסה דו-שלבית", () => {
  test("הצטרפות, כניסה, ויציאה, והכול נרשם בלי הטלפון, המייל והקוד", async () => {
    const { user, email } = await enrolled();
    const session = await signIn(email.toUpperCase());
    expect(await sessionUser(session)).toMatchObject({ id: user.userId, role: "agent", agencyId: a.id });
    await logout(session);
    expect(await sessionUser(session)).toBeNull();
    const rows = (await owner.query("select action, details::text from audit_log where actor_user_id = $1 order by id", [user.userId])).rows;
    expect(rows.map((r) => r.action)).toEqual(["sms_code", "update", "sms_code", "login", "logout"]);
    expect(rows.map((r) => r.details).join()).not.toMatch(/\d{6}|@/);
  });

  test("בלי מייל, טלפון וסיסמה נכונים לא נשלח קוד", async () => {
    const { email } = await enrolled();
    mail.mockReset();
    expect(await startLogin(email, "050-0000002", PASSWORD)).toEqual({ result: "denied" });
    expect(await startLogin(email, "", PASSWORD)).toEqual({ result: "denied" });
    expect(await startLogin(email, PHONE, "סיסמה-אחרת-לגמרי")).toEqual({ result: "denied" });
    expect(await startLogin("nobody@example.test", PHONE, PASSWORD)).toEqual({ result: "denied" });
    expect(mail).not.toHaveBeenCalled();
  });

  test("קוד שגוי, קוד שפג וקוד של עובד אחר לא נכנסים", async () => {
    const x = await enrolled(), y = await enrolled();
    const cx = await challenge(x.email), codeX = lastCode();
    const cy = await challenge(y.email), codeY = lastCode();
    expect(await finishLogin(cx, wrong(codeX))).toEqual({ result: "code" });
    if (codeX !== codeY) expect(await finishLogin(cy, codeX)).toEqual({ result: "code" });
    expect(await finishLogin("לא-קיים", codeX)).toEqual({ result: "expired" });
    await owner.query("update login_codes set code_expires_at = now() where user_id = $1", [x.user.userId]);
    expect(await finishLogin(cx, codeX)).toEqual({ result: "expired" });
    expect((await finishLogin(cy, codeY)).result).toBe("ok");
  });

  test("אותו קוד לא עובד פעמיים, גם במקביל", async () => {
    const { email } = await enrolled();
    const c = await challenge(email), code = lastCode();
    const both = await Promise.all([finishLogin(c, code), finishLogin(c, code)]);
    expect(both.filter((r) => r.result === "ok")).toHaveLength(1);
  });

  test("חמישה קודים שגויים נועלים, גם אם מתחילים כניסה מחדש באמצע", async () => {
    const { user, email } = await enrolled();
    const first = await challenge(email);
    for (let i = 0; i < 3; i++) await finishLogin(first, wrong(lastCode()));
    const second = await challenge(email);
    await Promise.all([1, 2].map(() => finishLogin(second, wrong(lastCode()))));
    expect(await finishLogin(second, lastCode())).toEqual({ result: "expired" });
    expect(await resendLoginCode(second)).toBe("expired");
    expect(await startLogin(email, PHONE, PASSWORD)).toEqual({ result: "denied" });
    await owner.query("update users set locked_until = now() - interval '1 second' where id = $1", [user.userId]);
    expect(await signIn(email)).toBeTruthy();
  });

  test("חמש סיסמאות שגויות נועלות", async () => {
    const { email } = await enrolled();
    for (let i = 0; i < 5; i++) await startLogin(email, PHONE, "סיסמה-שגויה-לגמרי");
    expect(await startLogin(email, PHONE, PASSWORD)).toEqual({ result: "denied" });
  });

  test("שליחה חוזרת מחליפה את הקוד, ואחרי חמישה קודים בשעה נעצרת", async () => {
    const { user, email } = await enrolled();
    const c = await challenge(email), first = lastCode();
    expect(await resendLoginCode(c)).toBe("ok");
    if (first !== lastCode()) expect(await finishLogin(c, first)).toEqual({ result: "code" });
    for (let i = 0; i < 3; i++) expect(await resendLoginCode(c)).toBe("ok");
    const sent = mail.mock.calls.length;
    expect(await resendLoginCode(c)).toBe("limit");
    expect(await startLogin(email, PHONE, PASSWORD)).toEqual({ result: "limit" });
    expect(mail).toHaveBeenCalledTimes(sent);
    await owner.query("update users set sms_window_at = now() - interval '61 minutes' where id = $1", [user.userId]);
    expect(await resendLoginCode(c)).toBe("ok");
  });

  test("תקלה בשליחת הקוד מוחזרת למשתמש", async () => {
    const { email } = await enrolled();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mail.mockRejectedValueOnce(new Error("down"));
    expect(await startLogin(email, PHONE, PASSWORD)).toEqual({ result: "send" });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  test("עם LOGIN_CODE_CHANNEL=sms הקוד הולך לטלפון, גם למי שהצטרף במייל", async () => {
    const x = await enrolled(), y = await invited();
    vi.stubEnv("LOGIN_CODE_CHANNEL", "sms");
    mail.mockReset();
    const smsCode = () => /\d{6}/.exec(sms.mock.lastCall![1])![0];
    const c = await challenge(x.email);
    expect(sms).toHaveBeenLastCalledWith(E164, expect.stringMatching(/\d{6}/));
    expect(sms.mock.lastCall![1].length).toBeLessThanOrEqual(70);
    expect(await resendLoginCode(c)).toBe("ok");
    expect((await finishLogin(c, smsCode())).result).toBe("ok");
    expect(await startJoin(y.token, PHONE, PASSWORD)).toBe("ok");
    expect(await resendJoinCode(y.token)).toBe("ok");
    expect(await finishJoin(y.token, smsCode())).toBe("ok");
    expect(sms).toHaveBeenCalledTimes(4);
    expect(mail).not.toHaveBeenCalled();
  });

  test("ערוץ לא מוכר לא שולח כלום", async () => {
    const { email } = await enrolled();
    mail.mockReset();
    vi.stubEnv("LOGIN_CODE_CHANNEL", "whatsapp");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await startLogin(email, PHONE, PASSWORD)).toEqual({ result: "send" });
    expect(mail).not.toHaveBeenCalled();
    log.mockRestore();
  });

  test("השבתה, איפוס וחוסר פעילות מנתקים כניסה קיימת", async () => {
    const x = await enrolled();
    const session = await signIn(x.email);
    await owner.query("update sessions set last_seen_at = now() - interval '61 minutes' where token_hash = $1", [hashToken(session)]);
    expect(await sessionUser(session)).toBeNull();
    await owner.query("update sessions set last_seen_at = now() where token_hash = $1", [hashToken(session)]);
    expect(await sessionUser(session)).not.toBeNull();
    const pending = await challenge(x.email), code = lastCode();
    await withUser(a.users.owner, (tx) => tx.query("update users set status = 'disabled' where id = $1", [x.user.userId]));
    expect(await sessionUser(session)).toBeNull();
    expect(await finishLogin(pending, code)).toEqual({ result: "expired" });

    const y = await enrolled();
    const second = await signIn(y.email);
    const half = await challenge(y.email), halfCode = lastCode();
    await inviteUser(a.users.owner, y.user.userId);
    expect(await sessionUser(second)).toBeNull();
    expect(await finishLogin(half, halfCode)).toEqual({ result: "expired" });
  });

  test("רק בעל הסוכנות של העובד יכול להזמין אותו", async () => {
    const target = a.users.agent2.userId;
    for (const ctx of [a.users.agent, a.users.billing, b.users.owner] as UserContext[]) {
      await expect(inviteUser(ctx, target)).rejects.toThrow(/not allowed/);
    }
  });
});
