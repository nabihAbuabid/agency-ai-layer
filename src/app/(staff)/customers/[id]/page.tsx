import { revalidatePath } from "next/cache";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { isUuid, requireUser } from "@/auth/session";
import { optOutToken } from "@/cases/opt-out";
import { decideFinding, getCase, REVOCABLE, revokeConsent, type CaseRow } from "@/cases/repository";
import { withUser } from "@/db/context";
import { env } from "@/env";
import { DocumentError, removeDocument } from "@/documents/documents";
import { ActionForm, type FormState } from "../../../form";
import { date, dateTime, label, PAYMENT } from "../../../labels";
import { CopyLink } from "../../links/copy";
import { UploadDocument } from "./upload";

type Column = [title: string, show: (r: CaseRow) => React.ReactNode];

function Section({ title, rows, columns, children }: { title: string; rows: CaseRow[]; columns: Column[]; children?: React.ReactNode }) {
  return (
    <section className="card"><h2>{title}</h2>
      {children}
      {rows.length === 0 ? <p className="muted">אין רשומות.</p> : (
        <table><thead><tr>{columns.map(([t]) => <th key={t}>{t}</th>)}</tr></thead>
          <tbody>{rows.map((r) => <tr key={String(r.id)}>{columns.map(([t, show]) => <td key={t}>{show(r)}</td>)}</tr>)}</tbody></table>
      )}
    </section>
  );
}

const choice = z.object({
  choice: z.enum(["approved", "rejected"]),
  reason: z.string().trim().max(500).transform((v) => v || null),
});

async function decide(customerId: string, findingId: string, seenDecision: string, seenAt: string | null, _: FormState, data: FormData): Promise<FormState> {
  "use server";
  const { ctx } = await requireUser("owner", "agent");
  if (!isUuid(customerId) || !isUuid(findingId)) return { error: "הממצא לא נמצא." };
  const input = choice.safeParse(Object.fromEntries(data));
  if (!input.success) return { error: "צריך לבחור אישור או דחייה. הנימוק הוא עד 500 תווים." };
  const { choice: decision, reason } = input.data;
  if (decision === "rejected" && (reason?.length ?? 0) < 2) return { error: "כדי לדחות ממצא צריך לכתוב נימוק." };
  const saved = await withUser(ctx, (tx) => decideFinding(tx, { id: findingId, customerId, seenDecision, seenAt, decision, reason }));
  revalidatePath(`/customers/${customerId}`);
  return saved ? {} : { error: "ההחלטה השתנתה בינתיים. כדאי לבדוק מה מופיע עכשיו לפני שמחליטים שוב." };
}

async function remove(customerId: string, id: string): Promise<FormState> {
  "use server";
  const { ctx } = await requireUser("owner", "agent", "referent");
  if (!isUuid(customerId) || !isUuid(id)) return { error: "המסמך לא נמצא." };
  try {
    await removeDocument(ctx, { id, customerId });
  } catch (error) {
    if (error instanceof DocumentError) return { error: error.message };
    console.error("Document delete failed", error instanceof Error ? error.message : "unknown");
    return { error: "המסמך לא נמחק בגלל תקלה. אפשר לנסות שוב." };
  }
  revalidatePath(`/customers/${customerId}`);
  return {};
}

async function revoke(customerId: string, kind: string): Promise<FormState> {
  "use server";
  const { ctx } = await requireUser("owner", "agent", "referent");
  const parsed = z.enum(REVOCABLE).safeParse(kind);
  if (!isUuid(customerId) || !parsed.success) return { error: "הבקשה לא תקינה. כדאי לרענן את הדף." };
  if (!await withUser(ctx, (tx) => revokeConsent(tx, customerId, parsed.data))) return { error: "התיק לא נמצא." };
  revalidatePath(`/customers/${customerId}`);
  return {};
}

const CONSENT_NAMES: Record<string, string> = { har_habituach: "להביא מידע מהר הביטוח", maslaka: "להביא מידע מהמסלקה", policies: "להביא פוליסות מחברות הביטוח", marketing: "לשלוח ללקוח הודעות" };

/** מה מותר לנו כרגע, ומי ביטל ומתי. */
function ConsentState({ row }: { row: CaseRow }) {
  const messages = row.kind === "marketing";
  if (row.state === "revoked") return (
    <>
      <strong className="stopped">{messages ? "אסור, הלקוח ביקש הסרה" : "אסור, הלקוח ביטל"}</strong>
      <div className="muted">{dateTime(row.revoked_at)}{row.by_link ? ", בוטל מהקישור האישי של הלקוח" : row.revoked_by_name ? `, רשם: ${row.revoked_by_name}` : ""}</div>
      {Number(row.stopped) > 0 && <div className="muted">{row.stopped === 1 ? "פעולה אחת שחיכתה בתור בוטלה" : `${row.stopped} פעולות שחיכו בתור בוטלו`}</div>}
      {!messages && <div>התיק לא ייקרא משורנס עד שהלקוח יחתום שוב. {row.surense_done_at ? `בוטל גם בשורנס, סימן: ${row.surense_done_name}.` : "צריך לבטל גם בשורנס עצמה."}</div>}
    </>
  );
  if (row.state === "signed") return <>{messages ? "הלקוח אישר" : "הלקוח חתם"} ב-{date(row.signed_at)}{row.valid_until ? `, בתוקף עד ${date(row.valid_until)}` : ""}</>;
  if (row.state === "expired") return <>פג תוקף ב-{date(row.valid_until)}</>;
  if (row.state === "pending") return <>{messages ? "ממתין לאישור הלקוח" : "ממתין לחתימת הלקוח"}</>;
  return <span className="muted">{messages ? "הלקוח לא ביקש הסרה" : "עוד לא נרשמה חתימה"}</span>;
}

function RevokeConsent({ row, customerId }: { row: CaseRow; customerId: string }) {
  if (row.state === "revoked") return null;
  const messages = row.kind === "marketing";
  return (
    <details className="remove"><summary>{messages ? "הלקוח לא רוצה הודעות" : "הלקוח ביקש לבטל"}</summary>
      {messages
        ? <p>המערכת תפסיק מיד לשלוח ללקוח הודעות, גם תזכורות. עדיין אפשר להתקשר אליו. אי אפשר להחזיר את זה מהמסך הזה.</p>
        : <p>המערכת תפסיק מיד להביא מידע חדש על הלקוח, ופעולות שמחכות בתור יבוטלו. כדי לחזור לזה הלקוח יצטרך לחתום שוב.</p>}
      <ActionForm action={revoke.bind(null, customerId, String(row.kind))} submit={messages ? "להפסיק את ההודעות" : "לבטל את ההרשאה"} />
    </details>
  );
}

/** ההחלטה הנוכחית, ולמי שרשאי להחליט גם הטופס. */
function FindingDecision({ row, customerId, canDecide }: { row: CaseRow; customerId: string; canDecide: boolean }) {
  const decided = row.decision !== "pending";
  const at = row.decided_at ? new Date(row.decided_at).toISOString() : null;
  const closed = row.work_status === "closed";
  const form = canDecide && !closed && (
    <ActionForm action={decide.bind(null, customerId, String(row.id), String(row.decision), at)}
      submit={[{ value: "approved", text: "אישור" }, { value: "rejected", text: "דחייה", quiet: true }]}>
      <label>נימוק (חובה בדחייה)<textarea name="reason" rows={2} maxLength={500} /></label>
    </ActionForm>
  );
  return (
    <div className="decision">
      <strong>{label(row.decision)}</strong>
      {decided && <div className="muted">{String(row.decided_by_name ?? "")}, {dateTime(row.decided_at)}</div>}
      {row.decision_reason && <p>{String(row.decision_reason)}</p>}
      {/* המפתח סוגר את "שינוי ההחלטה" אחרי שנשמרה החלטה חדשה. */}
      {row.decision === "approved" && <div>טיפול: {label(row.outcome ?? row.work_status)}, {row.assigned_name ? String(row.assigned_name) : "בלי סוכן"}</div>}
      {canDecide && closed && <p className="muted">כדי לשנות את ההחלטה צריך קודם לפתוח את הטיפול מחדש ברשימת העבודה.</p>}
      {form && (decided ? <details key={at}><summary>שינוי ההחלטה</summary>{form}</details> : form)}
    </div>
  );
}

export default async function CasePage({ params }: { params: Promise<{ id: string }> }) {
  const { user, ctx } = await requireUser();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { found, staff, assigned, token } = await withUser(ctx, async (tx) => ({
    found: await getCase(tx, id),
    token: user.role === "platform_admin" || user.role === "billing" ? null : await optOutToken(tx, id),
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
      {full && user.role !== "platform_admin" && <p><Link href={`/chat?customer=${id}`} prefetch={false}>לשאול את סוכן ה-AI על התיק</Link></p>}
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
        <Section title="ממצאים" rows={full.findings} columns={[["סוג", (r) => label(r.kind)], ["תחום", (r) => label(r.branch)], ["נימוק", (r) => String(r.reason)], ["מקור", (r) => String(r.source)], ["החלטה", (r) => <FindingDecision row={r} customerId={id} canDecide={user.role === "owner" || user.role === "agent"} />]]} />
        <Section title="פוליסות" rows={full.policies} columns={[["חברה", (r) => String(r.insurer)], ["תחום", (r) => label(r.branch)], ["מספר", (r) => <span className="ltr">{String(r.policy_number ?? "חסר")}</span>], ["פרמיה חודשית", (r) => r.premium_monthly ? `${r.premium_monthly} ₪` : "לא ידוע"], ["מקור", (r) => label(r.source)], ["נשלף", (r) => dateTime(r.fetched_at)]]} />
        <Section title="מה הלקוח מרשה לנו" rows={full.consent_states} columns={[["נושא", (r) => <strong>{CONSENT_NAMES[String(r.kind)]}</strong>], ["מצב", (r) => <ConsentState row={r} />],
          ...(user.role === "platform_admin" ? [] : [["", (r) => <RevokeConsent row={r} customerId={id} />] satisfies Column])]}>
          {token && <details className="self"><summary>קישור ללקוח, לביטול בעצמו</summary>
            <p>בקישור הזה הלקוח יכול להפסיק הודעות או לבטל הרשאות, בלי סיסמה. המערכת לא שולחת אותו לבד, וצריך להעתיק ולשלוח ללקוח. הוא אישי, ולכן לא שולחים אותו לאף אדם אחר.</p>
            <CopyLink url={new URL(`/u/${token}`, env("APP_URL")).toString()} name="לביטול" />
          </details>}
        </Section>
        {full.consents.length > 0 && <details className="card"><summary>כל ההסכמות שנרשמו ({full.consents.length})</summary>
          <table><thead><tr>{["סוג", "היקף", "מצב", "נחתם", "בתוקף עד", "בוטל"].map((t) => <th key={t}>{t}</th>)}</tr></thead>
            <tbody>{full.consents.map((r) => <tr key={String(r.id)}><td>{label(r.kind)}</td><td>{String(r.scope)}</td><td>{label(r.status)}</td><td>{date(r.signed_at)}</td><td>{date(r.valid_until)}</td><td>{date(r.revoked_at)}</td></tr>)}</tbody></table>
        </details>}
        <Section title="מסמכים" rows={full.documents} columns={[["סוג", (r) => label(r.kind)], ["קובץ", (r) => user.role === "platform_admin" ? String(r.file_name) : <a href={`/api/documents/${r.id}`} download>{String(r.file_name)}</a>], ["קריאה", (r) => label(r.read_status)], ["נקלט", (r) => <>{dateTime(r.created_at)}<div className="muted">{r.uploaded_by_name ? `ידנית, ${r.uploaded_by_name}` : "אוטומטית"}</div></>],
          ...(user.role === "platform_admin" ? [] : [["", (r) => (user.role === "owner" || r.kind !== "signed_consent") && (
            <details className="remove"><summary>מחיקה</summary>
              <p>הקובץ יימחק לצמיתות, ואי אפשר לשחזר אותו.</p>
              <ActionForm action={remove.bind(null, id, String(r.id))} submit="למחוק את הקובץ" />
            </details>
          )] satisfies Column])]}>
          {user.role !== "platform_admin" && <UploadDocument customerId={id} documentIds={full.documents.map((d) => String(d.id))} />}
        </Section>
        <Section title="פניות" rows={full.communications} columns={[["ערוץ", (r) => label(r.channel)], ["כיוון", (r) => r.direction === "outbound" ? "אל הלקוח" : "מהלקוח"], ["תוכן", (r) => String(r.body)], ["מצב", (r) => label(r.status)], ["נוצר", (r) => dateTime(r.created_at)]]} />
      </>}
    </>
  );
}
