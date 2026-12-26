import { revalidatePath } from "next/cache";
import Link from "next/link";
import { z } from "zod";
import { requireUser } from "@/auth/session";
import { audit, withUser } from "@/db/context";
import { dateTime, label } from "../../labels";

type Row = {
  id: string; customer_id: string | null; customer: string | null; kind: string; status: string;
  attempts: number; reason: string | null; run_at: Date; created_at: Date;
};

async function decide(id: string, retry: boolean) {
  "use server";
  const { ctx } = await requireUser("owner", "agent", "referent");
  await withUser(ctx, (tx) => tx.query("select app.job_decide($1, $2)", [z.uuid().parse(id), retry]));
  revalidatePath("/failures");
}

export default async function FailuresPage() {
  const { user, ctx } = await requireUser("owner", "agent", "referent", "platform_admin");
  const admin = user.role === "platform_admin";
  const rows = await withUser(ctx, async (tx) => {
    const found = (await tx.query<Row>(admin
      ? "select *, null as customer from app.jobs_for_admin()"
      : `select j.id, j.customer_id, c.full_name as customer, j.kind, j.status, j.attempts, j.reason, j.run_at, j.created_at
         from jobs j left join customers c on c.id = j.customer_id
         where j.status = 'failed' or (j.status = 'queued' and j.reason_code is not null)
         order by j.status, j.created_at desc limit 200`)).rows;
    await audit(tx, { action: "view_list", entity: "jobs", details: { customer_ids: [...new Set(found.map((r) => r.customer_id))] } });
    return found;
  });
  return (
    <>
      <h1>כשלים</h1>
      <p className="muted">פעולות שנעצרו ומחכות להכרעה, ופעולות שהמערכת תנסה שוב לבד.</p>
      <div className="card">{rows.length === 0 ? <p>אין כשלים פתוחים.</p> : (
        <table>
          <thead><tr><th>פעולה</th><th>לקוח</th><th>סיבה</th><th>ניסיונות</th><th>מצב</th><th>נוצר</th><th></th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td>{label(r.kind)}</td>
              <td>{r.customer_id && (admin
                ? <Link href={`/access?customer=${r.customer_id}`} prefetch={false}>בקשת גישה לתיק</Link>
                : <Link href={`/customers/${r.customer_id}`} prefetch={false}>{r.customer}</Link>)}</td>
              <td>{r.reason}</td><td>{r.attempts}</td>
              <td>{r.status === "failed" ? "דורש טיפול" : r.status === "running" ? "בביצוע" : `ינוסה שוב ב-${dateTime(r.run_at)}`}</td>
              <td>{dateTime(r.created_at)}</td>
              <td>{!admin && r.status === "failed" && <form className="row">
                <button formAction={decide.bind(null, r.id, true)}>לנסות שוב</button>
                <button formAction={decide.bind(null, r.id, false)} className="quiet">טופל ידנית</button>
              </form>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}</div>
    </>
  );
}
