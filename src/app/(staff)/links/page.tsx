import Link from "next/link";
import { requireUser } from "@/auth/session";
import { withUser } from "@/db/context";
import { env } from "@/env";
import { leadsAreLive } from "@/leads/leads";
import { LINK_ROLES, listLinks } from "@/links/links";
import { ActionForm } from "../../form";
import { setActive } from "./actions";
import { CopyLink } from "./copy";

export default async function LinksPage({ searchParams }: { searchParams: Promise<{ saved?: string }> }) {
  const { ctx } = await requireUser(...LINK_ROLES);
  const links = await withUser(ctx, listLinks);
  const { saved } = await searchParams;
  const done = links.find((l) => l.id === saved);
  const url = (token: string) => new URL(`/l/${token}`, env("APP_URL")).toString();
  return (
    <>
      <div className="row title"><h1>קישורים קבועים ({links.length})</h1><Link className="button" href="/links/new" prefetch={false}>יצירת קישור קבוע</Link></div>
      {!leadsAreLive() && <p className="warn">הקישורים בניסיון. אפשר לפתוח ולמלא אותם בפרטים מומצאים, אבל עדיין לא לפרסם ללקוחות.</p>}
      {done && <div className="card done" role="status"><strong>הקישור &quot;{done.name}&quot; נשמר</strong><CopyLink url={url(done.token)} name={done.name} /></div>}
      <div className="card">
        {links.length === 0 ? <p>אין עדיין קישורים. כדאי ליצור קישור לכל מקום שבו מפרסמים, וכך לדעת מאיפה הגיעו הלקוחות.</p> : (
          <table>
            <thead><tr><th>שם הקישור</th><th>מקור</th><th>{'מת"ל'}</th><th>מצב</th><th>הקישור</th><th>פעולות</th></tr></thead>
            <tbody>{links.map((l) => (
              <tr key={l.id}>
                <td><Link href={`/links/${l.id}`} prefetch={false}>{l.name}</Link></td><td>{l.source}</td><td>{l.manager_name}</td>
                <td>{l.active ? "פעיל" : "מושבת"}</td><td><CopyLink url={url(l.token)} name={l.name} /></td>
                <td><ActionForm action={setActive.bind(null, l.id, !l.active)} submit={l.active ? "השבתה" : "הפעלה"} quiet /></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </>
  );
}
