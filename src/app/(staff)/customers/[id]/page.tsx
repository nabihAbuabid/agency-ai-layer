import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { isUuid, requireUser } from "@/auth/session";
import { getCase, type CaseRow } from "@/cases/repository";
import { withUser } from "@/db/context";
import { ActionForm, type FormState } from "../../../form";
import { date, dateTime, label, PAYMENT } from "../../../labels";

type Column = [title: string, show: (r: CaseRow) => React.ReactNode];

function Section({ title, rows, columns }: { title: string; rows: CaseRow[]; columns: Column[] }) {
  return (
    <section className="card"><h2>{title}</h2>
      {rows.length === 0 ? <p className="muted">אין רשומות.</p> : (
        <table><thead><tr>{columns.map(([t]) => <th key={t}>{t}</th>)}</tr></thead>
          <tbody>{rows.map((r) => <tr key={String(r.id)}>{columns.map(([t, show]) => <td key={t}>{show(r)}</td>)}</tr>)}</tbody></table>
      )}
    </section>
  );
}

export default async function CasePage({ params }: { params: Promise<{ id: string }> }) {
  const { user, ctx } = await requireUser();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { found, staff, assigned } = await withUser(ctx, async (tx) => ({
    found: await getCase(tx, id),
    staff: user.role !== "owner" ? [] : (await tx.query<{ id: string; full_name: string; role: string }>(
      "select id, full_name, role from users where role in ('agent', 'referent') and status <> 'disabled' order by full_name")).rows,
    assigned: user.role !== "owner" ? [] : (await tx.query<{ user_id: string }>("select user_id from customer_assignments where customer_id = $1", [id])).rows.map((r) => r.user_id),
  }));
  if (!found) notFound();
  const { customer, full } = found;

  async function assign(_: FormState, data: FormData): Promise<FormState> {
    "use server";
    const { ctx } = await requireUser("owner");
    const agent = String(data.get("agent"));
    const referents = data.getAll("referents").map(String);
    if ((agent && !isUuid(agent)) || !referents.every(isUuid)) return { error: "הבחירה לא תקינה." };
    await withUser(ctx, async (tx) => {
      await tx.query("update customers set agent_id = $1 where id = $2", [agent || null, id]);
      await tx.query("delete from customer_assignments where customer_id = $1 and user_id <> all($2::uuid[])", [id, referents]);
      await tx.query(`insert into customer_assignments (agency_id, customer_id, user_id)
        select agency_id, $1, id from users where id = any($2::uuid[]) and role = 'referent' on conflict do nothing`, [id, referents]);
    });
    revalidatePath(`/customers/${id}`);
    return {};
  }

  return (
    <>
      <h1>{customer.full_name}</h1>
      <section className="card"><h2>פרטי קשר</h2><dl>
        <dt>טלפון</dt><dd><span className="ltr">{customer.phone ?? "חסר"}</span></dd>
        <dt>מייל</dt><dd><span className="ltr">{customer.email ?? "חסר"}</span></dd>
        <dt>ערוץ מועדף</dt><dd>{customer.preferred_channel ? label(customer.preferred_channel) : "לא נבחר"}</dd>
        <dt>תשלומים</dt><dd>{PAYMENT[customer.payment_status]}</dd>
        <dt>סוכן מטפל</dt><dd>{customer.agent_name ?? "לא שויך"}</dd>
        {full && <>
          <dt>תעודת זהות</dt><dd><span className="ltr">{String(full.identity?.id_number ?? "חסר")}</span></dd>
          <dt>תאריך הנפקה</dt><dd>{(full.identity?.id_issue_date as string) ?? "חסר"}</dd>
          <dt>תאריך לידה</dt><dd>{(full.identity?.birth_date as string) ?? "חסר"}</dd>
        </>}
      </dl></section>
      {user.role === "owner" && (
        <section className="card"><h2>שיוך</h2>
          <ActionForm action={assign} submit="שמירת שיוך" className="row">
            <label>סוכן מטפל<select name="agent" defaultValue={customer.agent_id ?? ""}>
              <option value="">לא שויך</option>
              {staff.filter((s) => s.role === "agent").map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}
            </select></label>
            <label>רפרנטים<select name="referents" multiple size={3} defaultValue={assigned}>
              {staff.filter((s) => s.role === "referent").map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}
            </select></label>
          </ActionForm>
        </section>
      )}
      {full && <>
        <Section title="ממצאים" rows={full.findings} columns={[["סוג", (r) => label(r.kind)], ["תחום", (r) => label(r.branch)], ["נימוק", (r) => String(r.reason)], ["מקור", (r) => String(r.source)], ["החלטה", (r) => label(r.decision)]]} />
        <Section title="פוליסות" rows={full.policies} columns={[["חברה", (r) => String(r.insurer)], ["תחום", (r) => label(r.branch)], ["מספר", (r) => <span className="ltr">{String(r.policy_number ?? "חסר")}</span>], ["פרמיה חודשית", (r) => r.premium_monthly ? `${r.premium_monthly} ₪` : "לא ידוע"], ["מקור", (r) => label(r.source)], ["נשלף", (r) => dateTime(r.fetched_at)]]} />
        <Section title="הסכמות" rows={full.consents} columns={[["סוג", (r) => label(r.kind)], ["היקף", (r) => String(r.scope)], ["מצב", (r) => label(r.status)], ["נחתם", (r) => date(r.signed_at)], ["בתוקף עד", (r) => date(r.valid_until)]]} />
        <Section title="מסמכים" rows={full.documents} columns={[["סוג", (r) => label(r.kind)], ["קובץ", (r) => String(r.file_name)], ["קריאה", (r) => label(r.read_status)], ["נקלט", (r) => dateTime(r.created_at)]]} />
        <Section title="פניות" rows={full.communications} columns={[["ערוץ", (r) => label(r.channel)], ["כיוון", (r) => r.direction === "outbound" ? "אל הלקוח" : "מהלקוח"], ["תוכן", (r) => String(r.body)], ["מצב", (r) => label(r.status)], ["נוצר", (r) => dateTime(r.created_at)]]} />
      </>}
    </>
  );
}
