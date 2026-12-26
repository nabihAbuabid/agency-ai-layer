import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isUuid, requireUser } from "@/auth/session";
import { withUser } from "@/db/context";
import { ActionForm, type FormState } from "../../form";
import { dateTime, label } from "../../labels";

const HOURS = 4;

async function request(_: FormState, data: FormData): Promise<FormState> {
  "use server";
  const { user, ctx } = await requireUser("platform_admin");
  const customer = String(data.get("customer")).trim();
  const reason = String(data.get("reason")).trim();
  if (!isUuid(customer) || reason.length < 5) return { error: "צריך מזהה תיק תקין וסיבה." };
  try {
    await withUser(ctx, (tx) => tx.query(
      "insert into access_grants (agency_id, customer_id, admin_id, reason) values ($1, $2, $3, $4)", [ctx.agencyId, customer, user.id, reason]));
  } catch (error) {
    if ((error as { code?: string }).code === "23503") return { error: "אין תיק כזה בסוכנות שנבחרה." };
    throw error;
  }
  revalidatePath("/access");
  return {};
}

async function decide(id: string, approve: boolean) {
  "use server";
  const { user, ctx } = await requireUser("owner");
  await withUser(ctx, (tx) => tx.query(
    `update access_grants set status = $2, decided_by = $3, decided_at = now(),
       expires_at = case when $2 = 'approved' then now() + make_interval(hours => $4) end
     where id = $1 and status = 'pending'`, [z.uuid().parse(id), approve ? "approved" : "denied", user.id, HOURS]));
  revalidatePath("/access");
}

async function revoke(id: string) {
  "use server";
  const { user, ctx } = await requireUser("owner");
  await withUser(ctx, (tx) => tx.query(
    "update access_grants set status = 'denied', decided_by = $2, decided_at = now(), expires_at = null where id = $1", [z.uuid().parse(id), user.id]));
  revalidatePath("/access");
}

export default async function AccessPage({ searchParams }: { searchParams: Promise<{ customer?: string }> }) {
  const { user, ctx } = await requireUser("owner", "platform_admin");
  const { customer } = await searchParams;
  const owner = user.role === "owner";
  const grants = !ctx.agencyId ? [] : await withUser(ctx, async (tx) => (await tx.query(
    `select g.*, c.full_name as customer, g.status = 'approved' and g.expires_at > now() as open
     from access_grants g left join customers c on c.id = g.customer_id order by g.requested_at desc limit 100`)).rows);
  return (
    <>
      <h1>גישת מנהל מערכת לתיקים</h1>
      <p className="muted">{owner ? `צוות AiDo לא רואה תיקים בלי אישור שלך. אישור תקף ל-${HOURS} שעות, לתיק אחד ולקריאה בלבד, וכל צפייה נרשמת ביומן.`
        : `הבקשה עוברת לאישור בעל הסוכנות. אישור תקף ל-${HOURS} שעות, לתיק אחד ולקריאה בלבד.`}</p>
      {!owner && <section className="card"><ActionForm action={request} submit="שליחת בקשה" className="row">
        <label>מזהה תיק<input name="customer" className="ltr" defaultValue={customer} required /></label>
        <label>סיבה<input name="reason" minLength={5} required /></label>
      </ActionForm></section>}
      <div className="card">{grants.length === 0 ? <p>אין בקשות גישה.</p> : (
        <table><thead><tr><th>תיק</th><th>סיבה</th><th>התבקש</th><th>מצב</th><th></th></tr></thead>
          <tbody>{grants.map((g) => (
            <tr key={g.id}><td>{g.customer ?? <span className="ltr">{g.customer_id}</span>}</td><td>{g.reason}</td><td>{dateTime(g.requested_at)}</td>
              <td>{g.open ? `פתוח עד ${dateTime(g.expires_at)}` : g.status === "approved" ? "הסתיים" : label(g.status)}</td>
              <td>{owner && g.status === "pending" && <form className="row">
                <button formAction={decide.bind(null, g.id, true)}>אישור ל-{HOURS} שעות</button>
                <button formAction={decide.bind(null, g.id, false)} className="quiet">דחייה</button>
              </form>}{owner && g.open && <form><button formAction={revoke.bind(null, g.id)} className="quiet">ביטול הגישה</button></form>}</td></tr>
          ))}</tbody></table>
      )}</div>
    </>
  );
}
