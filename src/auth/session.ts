import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import type { Role, UserContext } from "@/db/context";
import { sessionUser, type SessionUser } from "./service";

const SESSION = "aido_session";
const CHALLENGE = "aido_login";
const ADMIN_AGENCY = "aido_agency";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isUuid = (v: string) => UUID.test(v);

const options = () => ({
  httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge: 12 * 60 * 60,
});

export const setSession = async (token: string) => { (await cookies()).set(SESSION, token, options()); };
export const setAdminAgency = async (id: string) => { (await cookies()).set(ADMIN_AGENCY, id, options()); };
/** כניסה שמחכה לקוד. נשמרת בעוגייה ולא בכתובת, כדי שלא תישאר בהיסטוריה. */
export const setChallenge = async (token: string) => { (await cookies()).set(CHALLENGE, token, { ...options(), maxAge: 15 * 60 }); };
export const getChallenge = async () => (await cookies()).get(CHALLENGE)?.value;
export const clearChallenge = async () => { (await cookies()).delete(CHALLENGE); };
export async function takeSession(): Promise<string | undefined> {
  const jar = await cookies();
  const token = jar.get(SESSION)?.value;
  jar.delete(SESSION);
  jar.delete(ADMIN_AGENCY);
  return token;
}

const current = cache(async (): Promise<{ user: SessionUser; ctx: UserContext } | null> => {
  const jar = await cookies();
  const token = jar.get(SESSION)?.value;
  const user = token ? await sessionUser(token) : null;
  if (!user) return null;
  const chosen = jar.get(ADMIN_AGENCY)?.value;
  const agencyId = user.role === "platform_admin" ? (chosen && isUuid(chosen) ? chosen : null) : user.agencyId;
  return { user, ctx: { userId: user.id, role: user.role, agencyId } };
});

/** ל-route handler, שמחזיר קוד שגיאה ולא מעביר לדף אחר. */
export const currentSession = () => current();
export const isSignedIn = async () => (await current()) !== null;

/** נקרא בתחילת כל דף ופעולה. תפקיד שלא ברשימה מקבל "לא נמצא". */
export async function requireUser(...roles: Role[]) {
  const session = await current();
  if (!session) redirect("/login");
  if (roles.length && !roles.includes(session.user.role)) notFound();
  if (session.user.role === "platform_admin" && !session.ctx.agencyId && !roles.includes("platform_admin")) redirect("/agencies");
  return session;
}
