import { generateSecret, generateURI, verify } from "otplib";
import { appPool, withUser, type Role, type UserContext } from "@/db/context";
import { checkPassword, decrypt, encrypt, hashPassword, hashToken, newToken } from "./crypto";

export type SessionUser = {
  id: string; role: Role; fullName: string; agencyId: string | null; agencyName: string | null;
};

export const MIN_PASSWORD = 12;

/** מחזיר את מספר חלון הזמן של הקוד, או null אם הקוד שגוי. סובל סטייה של חלון אחד. */
async function totpStep(secret: string, code: string): Promise<number | null> {
  const token = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(token)) return null;
  const r = await verify({ secret, token, epochTolerance: 30 });
  return r.valid && "timeStep" in r ? r.timeStep : null;
}

/** מחזיר אסימון כניסה, או null. הסיבה לא נחשפת למי שמנסה להיכנס. */
export async function login(email: string, password: string, code: string): Promise<string | null> {
  const { rows } = await appPool().query("select * from app.auth_lookup($1)", [email]);
  const user = rows[0] as { id: string; password_hash: string; totp_secret_enc: string; locked: boolean } | undefined;
  const passwordOk = await checkPassword(password, user?.password_hash ?? null);
  if (!user || user.locked) return null;
  const step = passwordOk ? await totpStep(decrypt(user.totp_secret_enc), code) : null;
  if (step !== null) {
    const token = newToken();
    const { rows: ok } = await appPool().query("select app.auth_succeeded($1, $2, $3) as ok", [user.id, step, hashToken(token)]);
    if (ok[0].ok) return token;
  }
  await appPool().query("select app.auth_failed($1)", [user.id]);
  return null;
}

export async function sessionUser(token: string): Promise<SessionUser | null> {
  const { rows } = await appPool().query("select * from app.session_user($1)", [hashToken(token)]);
  const u = rows[0];
  return u ? { id: u.id, role: u.role, fullName: u.full_name, agencyId: u.agency_id, agencyName: u.agency_name } : null;
}

export async function logout(token: string): Promise<void> {
  await appPool().query("select app.session_end($1)", [hashToken(token)]);
}

/** מפיק קישור הזמנה חד-פעמי ל-72 שעות. מבטל סיסמה, אימות וכניסות קיימות. */
export async function inviteUser(ctx: UserContext, userId: string): Promise<string> {
  const token = newToken();
  await withUser(ctx, (tx) => tx.query("select app.invite_user($1, $2)", [userId, hashToken(token)]));
  return token;
}

export async function openInvite(token: string): Promise<{ email: string; fullName: string; uri: string; secret: string } | null> {
  const { rows } = await appPool().query("select * from app.invite_open($1, $2)", [hashToken(token), encrypt(generateSecret())]);
  if (!rows[0]) return null;
  const secret = decrypt(rows[0].totp_secret_enc);
  return {
    email: rows[0].email, fullName: rows[0].full_name, secret,
    uri: generateURI({ issuer: "AiDo", label: rows[0].email, secret }),
  };
}

export async function acceptInvite(token: string, password: string, code: string): Promise<"ok" | "expired" | "weak" | "code"> {
  if (password.length < MIN_PASSWORD) return "weak";
  const invite = await openInvite(token);
  if (!invite) return "expired";
  const step = await totpStep(invite.secret, code);
  if (step === null) return "code";
  const { rows } = await appPool().query("select app.invite_accept($1, $2, $3) as ok", [
    hashToken(token), await hashPassword(password), step,
  ]);
  return rows[0].ok ? "ok" : "expired";
}
