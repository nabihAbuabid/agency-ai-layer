import Link from "next/link";
import { showPhone } from "@/auth/phone";
import { requireUser } from "@/auth/session";
import { withUser } from "@/db/context";
import { LEAD_ROLES, listLeads } from "@/leads/leads";
import { dateTime } from "../../labels";
import { StatusForm } from "./status";
import { LeadTabs } from "./tabs";

export default async function LeadsPage() {
  const { user, ctx } = await requireUser(...LEAD_ROLES);
  const leads = await withUser(ctx, listLeads);
  return (
    <>
      <h1>לידים</h1>
      {user.role !== "referent" && <LeadTabs at="list" />}
      <div className="card">
        {leads.length === 0 ? <p>{user.role === "referent" ? "אין עדיין לידים בטיפולך." : "אין עדיין לידים. מי שימלא טופס מאחד הקישורים יופיע כאן."}</p> : (
          <table>
            <thead><tr><th>שם</th><th>טלפון</th><th>מאיפה הגיע</th><th>במה מתעניין</th><th>{'מת"ל'}</th><th>מתי</th><th>מצב</th></tr></thead>
            <tbody>{leads.map((l) => (
              <tr key={l.id}><td><Link href={`/leads/${l.id}`} prefetch={false}>{l.full_name}</Link></td><td><span className="ltr">{showPhone(l.phone)}</span></td>
                <td>{l.source}{l.link_name && <div className="muted">{l.link_name}</div>}</td><td>{[l.lead_type, l.lead_subtype].filter(Boolean).join(", ") || "לא צוין"}</td>
                <td>{l.manager_name}</td><td>{dateTime(l.created_at)}</td>
                <td className="decision lead-status"><StatusForm id={l.id} status={l.status} name={l.full_name} /></td></tr>
            ))}</tbody>
          </table>
        )}
        {leads.length === 200 && <p className="muted">מוצגים 200 האחרונים.</p>}
      </div>
    </>
  );
}
