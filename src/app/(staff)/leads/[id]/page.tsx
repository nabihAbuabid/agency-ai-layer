import Link from "next/link";
import { notFound } from "next/navigation";
import { showPhone } from "@/auth/phone";
import { isUuid, requireUser } from "@/auth/session";
import { withUser } from "@/db/context";
import { ID_SIDES } from "@/leads/form";
import { getLead, LEAD_ROLES } from "@/leads/leads";
import { dateTime } from "../../../labels";
import { StatusForm } from "../status";

export default async function LeadPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireUser(...LEAD_ROLES);
  const { id } = await params;
  const lead = isUuid(id) ? await withUser(ctx, (tx) => getLead(tx, id)) : null;
  if (!lead) notFound();
  const rows: [string, React.ReactNode][] = [
    ["טלפון", <span key="p" className="ltr">{showPhone(lead.phone)}</span>], ["מייל", <span key="m" className="ltr">{lead.email}</span>],
    ["תעודת זהות", lead.id_number], ["תאריך לידה", lead.birth_date], ["תאריך הנפקה", lead.id_issue_date],
    ["מגדר", lead.gender === "female" ? "נקבה" : "זכר"], ["מקום עבודה", lead.employer ?? "לא נמסר"], ["הערות", lead.notes ?? "אין"],
  ];
  return (
    <>
      <p><Link href="/leads" prefetch={false}>חזרה ללידים</Link></p>
      <h1>{lead.full_name}</h1>
      <section className="card"><h2>מצב הטיפול</h2><StatusForm id={lead.id} status={lead.status} name={lead.full_name} />{lead.status_at && <p className="muted">עודכן ב-{dateTime(lead.status_at)}</p>}</section>
      <section className="card"><h2>איך הגיע</h2><dl>
        <dt>מקור</dt><dd>{lead.source}{lead.link_name && ` (${lead.link_name})`}</dd>
        <dt>במה מתעניין</dt><dd>{[lead.lead_type, lead.lead_subtype].filter(Boolean).join(", ") || "לא צוין"}</dd>
        <dt>{'מת"ל'}</dt><dd>{lead.manager_name}</dd><dt>גורם מטפל</dt><dd>{lead.handler_name ?? "לא נבחר"}</dd>
        <dt>מתי</dt><dd>{dateTime(lead.created_at)}</dd><dt>אישר שמירת פרטים</dt><dd>{dateTime(lead.consented_at)}</dd>
      </dl></section>
      <section className="card"><h2>פרטים אישיים</h2><dl>{rows.map(([k, v]) => <div key={k} className="pairline"><dt>{k}</dt><dd>{v}</dd></div>)}</dl></section>
      <section className="card"><h2>צילום תעודת זהות</h2>
        {lead.files.length === 0 ? <p>לא צורף צילום.</p> : <ul>{lead.files.map((f) => <li key={f.id}>{ID_SIDES[f.side]}: <a href={`/api/leads/files/${f.id}`} download>{f.file_name}</a></li>)}</ul>}
        {lead.files.length > 0 && lead.files.length < 3 && <p className="warn">חסר: {(Object.keys(ID_SIDES) as (keyof typeof ID_SIDES)[]).filter((s) => !lead.files.some((f) => f.side === s)).map((s) => ID_SIDES[s]).join(", ")}</p>}
      </section>
      <section className="card"><h2>בני משפחה</h2>
        {lead.family.length === 0 ? <p>לא נוספו בני משפחה.</p> : <table><thead><tr><th>קרבה</th><th>שם</th><th>תאריך לידה</th><th>תעודת זהות</th></tr></thead>
          <tbody>{lead.family.map((m) => <tr key={m.id}><td>{m.relation === "spouse" ? "בן או בת זוג" : "ילד או ילדה"}</td><td>{m.full_name}</td><td>{m.birth_date}</td><td>{m.id_number ?? "לא נמסר"}</td></tr>)}</tbody></table>}
      </section>
    </>
  );
}
