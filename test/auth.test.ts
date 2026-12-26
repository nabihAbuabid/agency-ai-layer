import { generate } from "otplib";
import { beforeAll, describe, expect, test } from "vitest";
import { acceptInvite, inviteUser, login, logout, openInvite, sessionUser } from "@/auth/service";
import { hashToken } from "@/auth/crypto";
import { withUser, type UserContext } from "@/db/context";
import { addUser, makeAgency, owner, type Agency } from "./support/fixtures";

const PASSWORD = "סיסמה-ארוכה-לבדיקה";
const now = () => Math.floor(Date.now() / 1000);
let a: Agency, b: Agency;
beforeAll(async () => { a = await makeAgency("כניסה"); b = await makeAgency("אחרת"); });

/** עובד שהשלים הזמנה. מחזיר גם קוד מחלון הזמן הבא, כי הקוד של ההרשמה כבר נוצל. */
async function enrolled() {
  const user = await addUser("agent", a.id);
  const token = await inviteUser(a.users.owner, user.userId);
  const { email, secret } = (await openInvite(token))!;
  expect(await acceptInvite(token, PASSWORD, await generate({ secret }))).toBe("ok");
  return { user, email, secret, token, code: await generate({ secret, epoch: now() + 30 }) };
}

describe("כניסה דו-שלבית", () => {
  test("הזמנה, כניסה, ויציאה", async () => {
    const { user, email, code } = await enrolled();
    const session = await login(email.toUpperCase(), PASSWORD, code);
    expect(await sessionUser(session!)).toMatchObject({ id: user.userId, role: "agent", agencyId: a.id });
    await logout(session!);
    expect(await sessionUser(session!)).toBeNull();
    const actions = (await owner.query("select action from audit_log where actor_user_id = $1 order by id", [user.userId])).rows.map((r) => r.action);
    expect(actions).toEqual(["update", "login", "logout"]);
  });

  test("סיסמה נכונה בלי קוד נכון לא מספיקה, וגם להפך", async () => {
    const { email, code } = await enrolled();
    expect(await login(email, PASSWORD, "")).toBeNull();
    expect(await login(email, PASSWORD, "000000")).toBeNull();
    expect(await login(email, "סיסמה-אחרת-לגמרי", code)).toBeNull();
    expect(await login("nobody@example.test", PASSWORD, code)).toBeNull();
    expect(await login(email, PASSWORD, code)).not.toBeNull();
  });

  test("אותו קוד לא עובד פעמיים", async () => {
    const { email, code } = await enrolled();
    const both = await Promise.all([login(email, PASSWORD, code), login(email, PASSWORD, code)]);
    expect(both.filter(Boolean)).toHaveLength(1);
  });

  test("חמישה כישלונות נועלים גם מפני הפרטים הנכונים", async () => {
    const { user, email, code } = await enrolled();
    for (let i = 0; i < 5; i++) await login(email, "סיסמה-שגויה-לגמרי", code);
    expect(await login(email, PASSWORD, code)).toBeNull();
    await owner.query("update users set locked_until = now() - interval '1 second' where id = $1", [user.userId]);
    expect(await login(email, PASSWORD, code)).not.toBeNull();
  });

  test("הזמנה חד-פעמית, פגה, ודורשת סיסמה ארוכה וקוד", async () => {
    const used = await enrolled();
    expect(await openInvite(used.token)).toBeNull();
    const user = await addUser("agent", a.id);
    const token = await inviteUser(a.users.owner, user.userId);
    const { secret } = (await openInvite(token))!;
    expect((await openInvite(token))!.secret).toBe(secret);
    expect(await acceptInvite(token, "קצר", await generate({ secret }))).toBe("weak");
    expect(await acceptInvite(token, PASSWORD, "000000")).toBe("code");
    await owner.query("update user_invites set expires_at = now() where user_id = $1", [user.userId]);
    expect(await acceptInvite(token, PASSWORD, await generate({ secret }))).toBe("expired");
  });

  test("השבתה, איפוס וחוסר פעילות מנתקים כניסה קיימת", async () => {
    const x = await enrolled();
    const session = (await login(x.email, PASSWORD, x.code))!;
    await owner.query("update sessions set last_seen_at = now() - interval '61 minutes' where token_hash = $1", [hashToken(session)]);
    expect(await sessionUser(session)).toBeNull();
    await owner.query("update sessions set last_seen_at = now() where token_hash = $1", [hashToken(session)]);
    expect(await sessionUser(session)).not.toBeNull();
    await withUser(a.users.owner, (tx) => tx.query("update users set status = 'disabled' where id = $1", [x.user.userId]));
    expect(await sessionUser(session)).toBeNull();

    const y = await enrolled();
    const second = (await login(y.email, PASSWORD, y.code))!;
    await inviteUser(a.users.owner, y.user.userId);
    expect(await sessionUser(second)).toBeNull();
  });

  test("רק בעל הסוכנות של העובד יכול להזמין אותו", async () => {
    const target = a.users.agent2.userId;
    for (const ctx of [a.users.agent, a.users.billing, b.users.owner] as UserContext[]) {
      await expect(inviteUser(ctx, target)).rejects.toThrow(/not allowed/);
    }
  });
});
