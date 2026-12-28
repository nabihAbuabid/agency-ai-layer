import { appPool, withUser, type Role, type UserContext } from "@/db/context";
import { checkPassword, hashCode, hashPassword, hashToken, newCode, newToken } from "./crypto";
import { sendEmail } from "./email";
import { normalizePhone } from "./phone";

export type SessionUser = {
  id: string; role: Role; fullName: string; agencyId: string | null; agencyName: string | null;
};

export const MIN_PASSWORD = 12;

/** הסיבה לכישלון בשליחה נרשמת בשרת בלי כתובת המייל, והמשתמש רואה הודעה כללית. */
async function sendCode(email: string, code: string): Promise<"ok" | "email"> {
  try {
    await sendEmail(email, "קוד אימות ל-AiDo", `קוד האימות שלך ל-AiDo: ${code}\nבתוקף ל-5 דקות. אין למסור אותו לאף אחד.`);
    return "ok";
  } catch (error) {
    console.error("Login code not sent:", error instanceof Error ? error.message : error);
    return "email";
  }
}

export type LoginStart = { result: "ok"; challenge: string } | { result: "denied" | "limit" | "email" };

/** שלב ראשון: מייל, טלפון וסיסמה. רק אם שלושתם נכונים נשלח קוד. מה מהם שגוי לא נחשף. */
export async function startLogin(email: string, phone: string, password: string): Promise<LoginStart> {
  const { rows } = await appPool().query("select * from app.auth_lookup($1)", [email]);
  const user = rows[0] as { id: string; email: string; password_hash: string; phone: string; locked: boolean } | undefined;
  const passwordOk = await checkPassword(password, user?.password_hash ?? null);
  if (!user || user.locked) return { result: "denied" };
  if (!passwordOk || normalizePhone(phone) !== user.phone) {
    await appPool().query("select app.auth_failed($1)", [user.id]);
    return { result: "denied" };
  }
  const challenge = newToken();
  const code = newCode();
  const { rows: started } = await appPool().query("select app.login_start($1, $2, $3) as ok", [user.id, hashToken(challenge), hashCode(code)]);
  if (!started[0].ok) return { result: "limit" };
  const result = await sendCode(user.email, code);
  return result === "ok" ? { result, challenge } : { result };
}

/** המייל שאליו נשלח הקוד, או null אם צריך להתחיל את הכניסה מחדש. */
export async function loginEmail(challenge: string): Promise<string | null> {
  const { rows } = await appPool().query("select app.login_email($1) as email", [hashToken(challenge)]);
  return rows[0].email;
}

export async function resendLoginCode(challenge: string): Promise<"ok" | "expired" | "limit" | "email"> {
  const email = await loginEmail(challenge);
  if (!email) return "expired";
  const code = newCode();
  const { rows } = await appPool().query("select app.login_resend($1, $2) as result", [hashToken(challenge), hashCode(code)]);
  return rows[0].result === "ok" ? sendCode(email, code) : rows[0].result;
}

/** שלב שני. מחזיר אסימון כניסה, או למה לא. */
export async function finishLogin(challenge: string, code: string): Promise<{ result: "ok"; session: string } | { result: "code" } | { result: "expired" }> {
  const session = newToken();
  const { rows } = await appPool().query("select app.login_verify($1, $2, $3) as result", [hashToken(challenge), hashCode(code), hashToken(session)]);
  return rows[0].result === "ok" ? { result: "ok", session } : { result: rows[0].result };
}

export async function sessionUser(token: string): Promise<SessionUser | null> {
  const { rows } = await appPool().query("select * from app.session_user($1)", [hashToken(token)]);
  const u = rows[0];
  return u ? { id: u.id, role: u.role, fullName: u.full_name, agencyId: u.agency_id, agencyName: u.agency_name } : null;
}

export async function logout(token: string): Promise<void> {
  await appPool().query("select app.session_end($1)", [hashToken(token)]);
}

/** מפיק קישור הזמנה חד-פעמי ל-72 שעות. מבטל סיסמה, טלפון וכניסות קיימות. */
export async function inviteUser(ctx: UserContext, userId: string): Promise<string> {
  const token = newToken();
  await withUser(ctx, (tx) => tx.query("select app.invite_user($1, $2)", [userId, hashToken(token)]));
  return token;
}

/** phone הוא הטלפון שנקבע, או null אם עוד לא נשלח קוד. */
export async function openInvite(token: string): Promise<{ email: string; fullName: string; phone: string | null } | null> {
  const { rows } = await appPool().query("select * from app.invite_open($1)", [hashToken(token)]);
  return rows[0] ? { email: rows[0].email, fullName: rows[0].full_name, phone: rows[0].phone } : null;
}

type InviteCode = "ok" | "expired" | "limit" | "email";

/** שומר טלפון וסיסמה בהזמנה ושולח קוד למייל שבעל הסוכנות הגדיר. החשבון נפתח רק אחרי אימות הקוד. */
export async function startJoin(token: string, phoneInput: string, password: string): Promise<InviteCode | "phone" | "weak"> {
  const phone = normalizePhone(phoneInput);
  if (!phone) return "phone";
  if (password.length < MIN_PASSWORD) return "weak";
  const invite = await openInvite(token);
  if (!invite) return "expired";
  const code = newCode();
  const { rows } = await appPool().query("select app.invite_code($1, $2, $3, $4) as result",
    [hashToken(token), hashCode(code), phone, await hashPassword(password)]);
  return rows[0].result === "ok" ? sendCode(invite.email, code) : rows[0].result;
}

export async function resendJoinCode(token: string): Promise<InviteCode> {
  const invite = await openInvite(token);
  if (!invite?.phone) return "expired";
  const code = newCode();
  const { rows } = await appPool().query("select app.invite_code($1, $2) as result", [hashToken(token), hashCode(code)]);
  return rows[0].result === "ok" ? sendCode(invite.email, code) : rows[0].result;
}

export async function finishJoin(token: string, code: string): Promise<"ok" | "expired" | "code" | "code_expired"> {
  const { rows } = await appPool().query("select app.invite_accept($1, $2) as result", [hashToken(token), hashCode(code)]);
  return rows[0].result;
}
