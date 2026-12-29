import { appPool } from "@/db/context";

/** הפונקציה במסד מוחקת בכל הסוכנויות, ורק מה שפג תוקפו. לכן אין כאן הקשר של משתמש. */
export const purgeExpiredChats = async (): Promise<number> => (await appPool().query("select app.chat_purge() as n")).rows[0].n;
