import type { Tx, UserContext } from "@/db/context";
import type { Action } from "./store";

/**
 * העובד הכריע על פעולה. הביצוע וסימון הפעולה הם עסקה אחת, והשורה ננעלת קודם,
 * ולכן לחיצה כפולה מבצעת פעם אחת. מחזיר null כשכבר הוכרעה או שאין יותר גישה לתיק.
 */
export async function decideAction(tx: Tx, ctx: UserContext, id: string, approve: boolean): Promise<"done" | "cancelled" | "failed" | null> {
  const action = (await tx.query<Action>(
    `select a.id, a.customer_id, a.kind, a.payload from chat_actions a
     where a.id = $1 and a.status = 'pending' and exists (select from chat_messages m where m.id = a.message_id and m.status = 'done') for update of a`, [id])).rows[0];
  if (!action) return null;
  const status = !approve ? "cancelled" : (await perform(tx, ctx, action)) ? "done" : "failed";
  await tx.query("update chat_actions set status = $2 where id = $1", [id, status]);
  return status;
}

async function perform(tx: Tx, ctx: UserContext, action: Action): Promise<boolean> {
  switch (action.kind) {
    case "draft_message": {
      const { channel, body, findingId } = action.payload;
      // נשמרת כטיוטה בלבד. ההסכמה ואישור הממצא נבדקים בכניסה לתור ובשליחה.
      await tx.query(`insert into communications (agency_id, customer_id, finding_id, channel, direction, body, status, assigned_to)
        values ($1, $2, $3, $4, 'outbound', $5, 'draft', $6)`, [ctx.agencyId, action.customer_id, findingId ?? null, channel, body, ctx.userId]);
      return true;
    }
    case "retry_job":
      // false: המשימה כבר טופלה בינתיים.
      return (await tx.query("select app.job_decide($1, true) as ok", [action.payload.jobId])).rows[0].ok;
  }
}
