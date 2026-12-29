/** רץ פעם אחת כשהשרת עולה. מוחק שיחות צ'אט שפג תוקפן, כי תהליך הרקע לא פועל בכל סביבה. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.DATABASE_APP_URL) return;
  const { purgeExpiredChats } = await import("./chat/purge");
  const run = () => purgeExpiredChats().catch((e: unknown) => console.error("Chat purge failed", e instanceof Error ? e.name : "unknown"));
  void run();
  setInterval(run, 60 * 60_000).unref();
}
