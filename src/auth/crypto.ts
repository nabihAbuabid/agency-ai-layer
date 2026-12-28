import { createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { env } from "@/env";

const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, 32, SCRYPT, (e, key) => (e ? reject(e) : resolve(key))),
  );

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64")}$${(await derive(password, salt)).toString("base64")}`;
}

export async function checkPassword(password: string, stored: string | null): Promise<boolean> {
  // גם כשאין משתמש כזה מחשבים, כדי שזמן התשובה לא יסגיר אילו כתובות קיימות.
  const [, salt, hash] = (stored ?? `scrypt$${"A".repeat(22)}==$${"A".repeat(43)}=`).split("$");
  const same = timingSafeEqual(await derive(password, Buffer.from(salt, "base64")), Buffer.from(hash, "base64"));
  return same && stored !== null;
}

export const newToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** קוד של שש ספרות קל לנחש מתוך טביעה רגילה, ולכן הטביעה תלויה גם במפתח שלא נמצא במסד. */
export const newCode = () => String(randomInt(1_000_000)).padStart(6, "0");
export function hashCode(code: string): string {
  const key = Buffer.from(env("APP_ENCRYPTION_KEY"), "base64");
  if (key.length !== 32) throw new Error("APP_ENCRYPTION_KEY must be 32 bytes in base64");
  return createHmac("sha256", key).update(code.replace(/\s/g, "")).digest("hex");
}
