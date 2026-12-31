import { Pool, type PoolClient } from "pg";
import { env } from "@/env";

export type Role = "owner" | "agent" | "referent" | "billing" | "platform_admin";

/** מי מבצע את הבקשה, ובאיזו סוכנות. אצל מנהל מערכת הסוכנות היא זו שבחר לצפות בה. */
export type UserContext = { userId: string; role: Role; agencyId: string | null };
export type WorkerContext = { agencyId: string; jobId?: string; actor: "model" | "system" };
export type Tx = Pick<PoolClient, "query">;

let app: Pool | undefined;
let worker: Pool | undefined;
export const appPool = () => (app ??= new Pool({ connectionString: env("DATABASE_APP_URL"), max: 10 }));
export const workerPool = () => (worker ??= new Pool({ connectionString: env("DATABASE_WORKER_URL"), max: 5 }));

export async function closePools(): Promise<void> {
  await Promise.all([app?.end(), worker?.end()]);
  app = worker = undefined;
}

async function transaction<T>(pool: Pool, settings: Record<string, string>, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("begin");
    // is_local=true: ההקשר נמחק בסוף העסקה ולא עובר לבקשה הבאה באותו חיבור.
    for (const [key, value] of Object.entries(settings)) {
      await client.query("select set_config($1, $2, true)", [key, value]);
    }
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch((e: Error) => (broken = e));
    throw error;
  } finally {
    client.release(broken);
  }
}

/** הדרך היחידה של האתר לנתוני סוכנות. המסד מסנן לפי הסוכנות, המשתמש והתפקיד. */
export function withUser<T>(ctx: UserContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(
    appPool(),
    { "app.agency_id": ctx.agencyId ?? "", "app.user_id": ctx.userId, "app.role": ctx.role },
    fn,
  );
}

/** טופס ציבורי, בלי עובד. בלי הקשר המסד לא מחזיר אף שורה, ולכן אפשר רק לקרוא לפונקציות שנועדו לזה. */
export function withPublic<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(appPool(), {}, fn);
}

export function withWorker<T>(ctx: WorkerContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(
    workerPool(),
    { "app.agency_id": ctx.agencyId, "app.job_id": ctx.jobId ?? "", "app.actor": ctx.actor },
    fn,
  );
}

export type AuditEvent = {
  action: string;
  entity: string;
  entityId?: string | null;
  customerId?: string | null;
  /** מזהים ושמות שדות בלבד. לא ערכים של פרטי לקוח. */
  details?: Record<string, unknown>;
};

export async function audit(tx: Tx, e: AuditEvent): Promise<void> {
  await tx.query("select app.audit($1, $2, $3, $4, $5)", [
    e.action, e.entity, e.entityId ?? null, e.customerId ?? null, JSON.stringify(e.details ?? {}),
  ]);
}
