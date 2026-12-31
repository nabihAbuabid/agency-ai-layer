import Link from "next/link";
import { requireUser } from "@/auth/session";
import { withUser } from "@/db/context";
import { getResults, parsePeriod, PERIODS, rate, RESULT_ROLES, type Counts, type Period } from "@/leads/results";
import { LeadTabs } from "../tabs";

const PERIOD: Record<Period, string> = { all: "מההתחלה", year: "שנה אחרונה", quarter: "שלושה חודשים", month: "חודש אחרון" };

function Cells({ c }: { c: Counts }) {
  const percent = rate(c);
  return <>
    <td>{c.leads}</td><td>{c.customers}</td><td>{c.open}</td><td>{c.not_relevant}</td>
    <td>{percent === null ? <span className="muted">עוד אין</span> : <div className="rate"><strong>{percent}%</strong><span aria-hidden="true"><i style={{ width: `${percent}%` }} /></span></div>}</td>
  </>;
}

export default async function ResultsPage({ searchParams }: { searchParams: Promise<{ period?: string | string[] }> }) {
  const { user, ctx } = await requireUser(...RESULT_ROLES);
  const period = parsePeriod((await searchParams).period);
  const { total, sources } = await withUser(ctx, (tx) => getResults(tx, period));
  const percent = rate(total);
  return (
    <>
      <h1>לידים</h1>
      <LeadTabs at="results" />
      <p>{total.leads === 0 ? "עוד לא השאירו פרטים בתקופה הזאת." : <><strong>{total.leads}</strong> השאירו פרטים, ו-<strong>{total.customers}</strong> מהם הפכו ללקוחות ({percent}%).</>}
        {user.role === "agent" && <span className="muted"> מוצגים רק הלידים שלך.</span>}</p>
      <nav className="views small" aria-label="תקופה">
        {(Object.keys(PERIODS) as Period[]).map((p) => <Link key={p} href={`/leads/results?period=${p}`} prefetch={false} aria-current={p === period ? "page" : undefined}>{PERIOD[p]}</Link>)}
      </nav>
      <div className="card">
        {sources.length === 0 ? <p>אין מה להציג בתקופה הזאת. <Link href="/links" prefetch={false}>לרשימת הקישורים</Link></p> : (
          <table className="results">
            <thead><tr><th>איפה פורסם</th><th>השאירו פרטים</th><th>הפכו ללקוחות</th><th>עוד בטיפול</th><th>לא רלוונטי</th><th>אחוז שהפכו</th></tr></thead>
            {sources.map((s) => (
              <tbody key={s.source}>
                <tr className="source"><th scope="rowgroup">{s.source}</th><Cells c={s} /></tr>
                {s.links.map((l) => <tr key={l.link_id}><td>{l.name ?? "קישור של סוכן אחר"}{l.active === false && <span className="muted"> (מושבת)</span>}</td><Cells c={l} /></tr>)}
              </tbody>
            ))}
          </table>
        )}
      </div>
      <p className="muted">ליד נספר כלקוח כשמסמנים ברשימה &quot;הפך ללקוח&quot;. התקופה היא לפי היום שבו הושארו הפרטים.</p>
    </>
  );
}
