import Link from "next/link";
import { requireUser } from "@/auth/session";
import { listCustomers } from "@/cases/repository";
import { withUser } from "@/db/context";
import { PAYMENT } from "../labels";

export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { user, ctx } = await requireUser();
  const q = String((await searchParams).q ?? "");
  const customers = await withUser(ctx, (tx) => listCustomers(tx, q));
  return (
    <>
      <h1>לקוחות</h1>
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
