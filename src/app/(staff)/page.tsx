import { revalidatePath } from "next/cache";
import Link from "next/link";
import { isUuid, requireUser } from "@/auth/session";
import { listSelfRevoked, markDoneInSurense } from "@/cases/opt-out";
import { listCustomers } from "@/cases/repository";
import { withUser } from "@/db/context";
import { ActionForm, type FormState } from "../form";
import { dateTime, PAYMENT } from "../labels";

async function done(customerId: string, seen: string): Promise<FormState> {
  "use server";
  const { ctx } = await requireUser("owner", "agent", "referent");
  if (!isUuid(customerId) || Number.isNaN(Date.parse(seen))) return { error: "הבקשה לא תקינה. כדאי לרענן את הדף." };
  await withUser(ctx, (tx) => markDoneInSurense(tx, customerId, seen));
  revalidatePath("/");
  return {};
}

export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { user, ctx } = await requireUser();
  const q = String((await searchParams).q ?? "");
  const handles = user.role === "owner" || user.role === "agent" || user.role === "referent";
  const { customers, waiting } = await withUser(ctx, async (tx) => ({ customers: await listCustomers(tx, q), waiting: handles ? await listSelfRevoked(tx) : [] }));
  return (
    <>
      <h1>לקוחות</h1>
      {waiting.length > 0 && <section className="card attention"><h2>לקוחות שביטלו הרשאה מהקישור האישי</h2>
        <p className="muted">המערכת כבר הפסיקה להביא עליהם מידע. נשאר לבטל גם בשורנס, ואז לסמן כאן.</p>
        <table><thead><tr><th>לקוח</th><th>מתי ביטל</th><th></th></tr></thead>
          <tbody>{waiting.map((w) => <tr key={w.customer_id}><td><Link href={`/customers/${w.customer_id}`} prefetch={false}>{w.full_name}</Link></td><td>{dateTime(w.at)}</td>
            <td className="remove"><ActionForm action={done.bind(null, w.customer_id, w.at.toISOString())} submit="ביטלתי גם בשורנס" /></td></tr>)}</tbody></table>
      </section>}
      <form className="row card"><label>חיפוש לפי שם<input name="q" defaultValue={q} /></label><button>חיפוש</button></form>
      <div className="card">
        {customers.length === 0 ? (
          <p>{user.role === "platform_admin" ? "אין לך כרגע גישה מאושרת לתיקים בסוכנות הזו." : q ? "לא נמצאו לקוחות בשם הזה." : user.role === "owner" || user.role === "billing" ? "אין עדיין לקוחות בסוכנות." : "אין עדיין לקוחות שמשויכים אליך."}</p>
        ) : (
          <table>
            <thead><tr><th>שם</th><th>טלפון</th><th>מייל</th><th>תשלומים</th><th>סוכן מטפל</th></tr></thead>
            <tbody>{customers.map((c) => (
              <tr key={c.id}>
                <td><Link href={`/customers/${c.id}`} prefetch={false}>{c.full_name}</Link></td>
                <td className="ltr">{c.phone}</td><td className="ltr">{c.email}</td>
                <td>{PAYMENT[c.payment_status]}</td><td>{c.agent_name ?? "לא שויך"}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
        {customers.length === 200 && <p className="muted">מוצגים 200 הראשונים. אפשר לצמצם בחיפוש.</p>}
      </div>
    </>
  );
}
