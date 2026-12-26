import { workerPool } from "@/db/context";
import type { Job } from "./queue";

/**
 * כשל עם סיבה שמוצגת לסוכן ולמנהל המערכת. אין לכלול ב-message פרטים של לקוח.
 * permanent: ניסיון חוזר לא יעזור, ואדם צריך להכריע.
 */
export class JobError extends Error {
  constructor(readonly code: string, message: string, readonly permanent: boolean) {
    super(message);
    this.name = "JobError";
  }
}

export type Handler = (job: Job, signal: AbortSignal) => Promise<unknown>;
export type RunnerOptions = { handlers: Record<string, Handler>; agencyId?: string; leaseSeconds?: number };

/** מבצע משימה אחת, אם יש כזו שהגיע זמנה. מחזיר false כשאין מה לעשות. */
export async function runOnce({ handlers, agencyId, leaseSeconds = 120 }: RunnerOptions): Promise<boolean> {
  const db = workerPool();
  const { rows } = await db.query<Job>("select * from app.job_claim($1, $2)", [agencyId ?? null, leaseSeconds]);
  const job = rows[0];
  if (!job) return false;

  // אם החזקת המשימה אבדה, תהליך אחר עשוי כבר לבצע אותה, ולכן עוצרים מיד.
  const lost = new AbortController();
  const heartbeat = setInterval(async () => {
    try {
      const r = await db.query("select app.job_heartbeat($1, $2, $3) as ok", [job.id, job.lease_token, leaseSeconds]);
      if (!r.rows[0].ok) lost.abort(new Error("Job lease lost"));
    } catch {
      lost.abort(new Error("Job heartbeat failed"));
    }
  }, (leaseSeconds * 1000) / 3);

  try {
    const handler = handlers[job.kind];
    if (!handler) throw new JobError("UNKNOWN_KIND", `אין טיפול במשימה מסוג ${job.kind}`, true);
    const result = await handler(job, lost.signal);
    await db.query("select app.job_complete($1, $2, $3)", [job.id, job.lease_token, JSON.stringify(result ?? null)]);
  } catch (error) {
    // הודעה של שגיאה לא מוכרת עלולה להכיל פרטי לקוח, ולכן נשמר רק סוג השגיאה.
    const known = error instanceof JobError ? error
      : new JobError("UNEXPECTED", `תקלה לא צפויה (${error instanceof Error ? error.name : "unknown"})`, false);
    await db.query("select app.job_fail($1, $2, $3, $4, $5)", [job.id, job.lease_token, known.code, known.message, known.permanent]);
  } finally {
    clearInterval(heartbeat);
  }
  return true;
}

/** לולאה עד לעצירה. עצירה מחכה לסיום המשימה הנוכחית. */
export async function runLoop(options: RunnerOptions, stop: AbortSignal, idleMs = 2000): Promise<void> {
  while (!stop.aborted) {
    let worked = false;
    try {
      worked = await runOnce(options);
    } catch (error) {
      // המסד לא זמין: המשימה נשארת אצלו, וההחזקה שלה תפוג מעצמה.
      console.error("worker: queue unavailable", error instanceof Error ? error.name : error);
    }
    if (!worked && !stop.aborted) {
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); stop.removeEventListener("abort", done); resolve(); };
        const timer = setTimeout(done, idleMs);
        stop.addEventListener("abort", done);
      });
    }
  }
}
