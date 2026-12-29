import Link from "next/link";
import { requireUser, isUuid } from "@/auth/session";
import { audit, withUser } from "@/db/context";
import { ACTIONS, ACTOR, dateTime, label, term } from "../../labels";

const PAGE = 100;
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, ctx } = await requireUser("owner", "platform_admin");
  const raw = await searchParams;
  const f = Object.fromEntries(["actor", "user", "action", "customer", "from", "to", "before"].map((k) => [k, typeof raw[k] === "string" ? raw[k] : ""]));
  const { rows, staff } = await withUser(ctx, async (tx) => {
    const staff = (await tx.query<{ id: string; full_name: string }>("select id, full_name from users order by full_name")).rows;
    const rows = (await tx.query(
      `select l.id, l.at, l.actor_kind, l.action, l.entity, l.customer_id, l.details, u.full_name as actor, c.full_name as customer
       from audit_log l left join users u on u.id = l.actor_user_id left join customers c on c.id = l.customer_id
       where ($1 = '' or l.actor_kind = $1) and ($2::uuid is null or l.actor_user_id = $2) and ($3 = '' or l.action = $3)
         and ($4 = '' or strpos(lower(c.full_name), lower($4)) > 0 or l.customer_id::text = $4)
         and ($5::date is null or l.at >= ($5::date)::timestamp at time zone 'Asia/Jerusalem')
         and ($6::date is null or l.at < ($6::date + 1)::timestamp at time zone 'Asia/Jerusalem')
         and ($7::bigint is null or l.id < $7)
       order by l.id desc limit ${PAGE}`,
      [f.actor, isUuid(f.user) ? f.user : null, f.action, f.customer.trim(), isDay(f.from) ? f.from : null, isDay(f.to) ? f.to : null,
       /^\d{1,18}$/.test(f.before) ? f.before : null])).rows;
    await audit(tx, { action: "view_list", entity: "audit_log" });
    return { rows, staff };
  });
  const older = new URLSearchParams({ ...f, before: String(rows.at(-1)?.id ?? "") });
  return (
    <>
      <h1>יומן פעולות</h1>
      <form className="row card">
        <label>מי ביצע<select name="actor" defaultValue={f.actor}><option value="">הכול</option>{Object.entries(ACTOR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>עובד<select name="user" defaultValue={f.user}><option value="">כולם</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}</select></label>
        <label>פעולה<select name="action" defaultValue={f.action}><option value="">הכול</option>{[...Object.entries(ACTIONS), ...["read_case", "update_field", "signature_link", "upload_document", "finding_status"].map((k) => [`surense.${k}`, label(`surense.${k}`)])].map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>{user.role === "owner" ? "שם לקוח" : "מזהה תיק"}<input name="customer" defaultValue={f.customer} /></label>
        <label>מתאריך<input type="date" name="from" defaultValue={f.from} /></label>
        <label>עד תאריך<input type="date" name="to" defaultValue={f.to} /></label>
        <button>חיפוש</button>
      </form>
      <div className="card">{rows.length === 0 ? <p>לא נמצאו רשומות.</p> : (
        <table><thead><tr><th>מתי</th><th>מי</th><th>פעולה</th><th>תיק</th><th>פירוט</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}><td>{dateTime(r.at)}</td><td>{r.actor ?? (r.actor_kind === "user" ? "צוות AiDo" : ACTOR[r.actor_kind as keyof typeof ACTOR])}</td>
              <td>{ACTIONS[r.action] ?? label(r.action)}</td><td>{r.customer ?? (r.customer_id && <span className="ltr">{r.customer_id}</span>)}</td>
              <td className="muted">{[r.entity, ...(r.details.fields ?? []), r.details.phase, r.details.code, r.details.via].filter(Boolean).map(term).join(", ")}</td></tr>
          ))}</tbody></table>
      )}{rows.length === PAGE && <Link href={`/audit?${older}`} prefetch={false}>רשומות ישנות יותר</Link>}</div>
    </>
  );
}
