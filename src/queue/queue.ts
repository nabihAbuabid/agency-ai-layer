import type { Tx } from "@/db/context";

export type Job = {
  id: string; agency_id: string; customer_id: string | null; kind: string; payload: unknown;
  attempts: number; max_attempts: number; lease_token: string;
};

export type NewJob = {
  agencyId: string;
  kind: string;
  payload: unknown;
  /** מזהה את הפעולה עצמה. בקשה נוספת עם אותו מפתח מחזירה את המשימה הקיימת. בלי פרטי לקוח. */
  idempotencyKey: string;
  customerId?: string;
  createdBy?: string;
  runAt?: Date;
  maxAttempts?: number;
};

export async function enqueue(tx: Tx, job: NewJob): Promise<{ id: string; created: boolean }> {
  const inserted = await tx.query(
    `insert into jobs (agency_id, customer_id, kind, payload, idempotency_key, max_attempts, run_at, created_by)
     values ($1, $2, $3, $4, $5, $6, coalesce($7, now()), $8)
     on conflict (agency_id, idempotency_key) do nothing returning id`,
    [job.agencyId, job.customerId ?? null, job.kind, JSON.stringify(job.payload), job.idempotencyKey,
     job.maxAttempts ?? 5, job.runAt ?? null, job.createdBy ?? null],
  );
  if (inserted.rows[0]) return { id: inserted.rows[0].id, created: true };
  const existing = await tx.query("select id from jobs where agency_id = $1 and idempotency_key = $2", [
    job.agencyId, job.idempotencyKey,
  ]);
  if (!existing.rows[0]) throw new Error("A job with this key exists but is not visible to the caller");
  return { id: existing.rows[0].id, created: false };
}
