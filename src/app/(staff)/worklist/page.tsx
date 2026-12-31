import { revalidatePath } from "next/cache";
import Link from "next/link";
import { z } from "zod";
import { isUuid, requireUser } from "@/auth/session";
import { BRANCHES, getWorklist, LIST_LIMIT, listAgents, parseFilter, setWork, VIEWS, WORK, WORK_ROLES, type View, type Work, type WorkFilter } from "@/cases/worklist";
import { withUser } from "@/db/context";
import { ActionForm, type FormState } from "../../form";
import { dateTime, label } from "../../labels";

const VIEW: Record<View, string> = { open: "לטיפול", pending: "ממתינים לאישור", new: "חדשים", in_progress: "בטיפול", closed: "נסגרו", sold: "נמכרו" };
const WORK_TEXT: Record<Work, string> = { new: "חדש", in_progress: "בטיפול", sold: "נסגר: נמכר", not_relevant: "נסגר: לא רלוונטי", declined: "נסגר: הלקוח סירב" };

async function update(id: string, seen: Work, _: FormState, data: FormData): Promise<FormState> {
  "use server";
  const { ctx } = await requireUser(...WORK_ROLES);
  const work = z.enum(WORK).safeParse(data.get("work")), before = z.enum(WORK).safeParse(seen);
  if (!isUuid(id) || !work.success || !before.success) return { error: "הבחירה לא תקינה." };
  if (work.data === before.data) return {};
  const saved = await withUser(ctx, (tx) => setWork(tx, ctx, { id, seen: before.data, work: work.data }));
  revalidatePath("/worklist");
  return saved ? {} : { error: "הממצא השתנה בינתיים או עבר לסוכן אחר. כדאי לבדוק מה מופיע עכשיו." };
}

const href = (f: WorkFilter, view: View) => {
  const query = new URLSearchParams({ view });
  if (f.branch) query.set("branch", f.branch);
  if (f.agent) query.set("agent", f.agent);
  return `/worklist?${query}`;
};

export default async function WorklistPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, ctx } = await requireUser(...WORK_ROLES);
  const filter = parseFilter(await searchParams);
  const isOwner = user.role === "owner";
  const { list, agents } = await withUser(ctx, async (tx) => ({ list: await getWorklist(tx, ctx, filter), agents: isOwner ? await listAgents(tx) : [] }));
  const { rows, counts } = list;
  return (
    <>
      <div className="row title"><h1>רשימת עבודה</h1>{isOwner && <Link href="/worklist/settings" prefetch={false}>סוכנים ועדיפויות</Link>}</div>
      <form className="row card">
        <input type="hidden" name="view" value={filter.view} />
        <label>תחום<select name="branch" defaultValue={filter.branch ?? ""}>
          <option value="">הכול</option>{BRANCHES.map((b) => <option key={b} value={b}>{label(b)}</option>)}
        </select></label>
        {isOwner && <label>סוכן<select name="agent" defaultValue={filter.agent ?? ""}>
          <option value="">הכול</option><option value="none">בלי סוכן</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.full_name}</option>)}
        </select></label>}
        <button>סינון</button>
      </form>
      <nav className="views" aria-label="מצב הממצאים">
        {VIEWS.map((v) => <Link key={v} href={href(filter, v)} prefetch={false} aria-current={v === filter.view ? "page" : undefined}>{VIEW[v]} <strong>{counts[v]}</strong></Link>)}
      </nav>
      <p className="muted">סך כל הממצאים, כולל כאלה שנדחו: {counts.found}</p>
      <div className="card">
        {rows.length === 0 ? <p>אין ממצאים להצגה.</p> : (
          <table>
            <thead><tr><th>עדיפות</th><th>לקוח</th><th>ממצא</th><th>נימוק</th>{isOwner && <th>סוכן</th>}<th>טיפול</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td><span className="priority">עדיפות </span>{r.priority}</td>
                <td><Link href={`/customers/${r.customer_id}`} prefetch={false}>{r.customer}</Link></td>
                <td>{label(r.kind)}, {label(r.branch)}</td>
                <td>{r.reason}<div className="muted">מקור: {r.source}</div></td>
                {isOwner && <td>{r.agent_name ?? (r.decision === "pending" ? "ייקבע באישור" : "בלי סוכן")}</td>}
                <td className="decision">
                  {r.decision === "pending" ? <Link href={`/customers/${r.customer_id}`} prefetch={false}>לאישור או דחייה בתיק</Link> : <>
                    {/* המפתח מאפס את הבחירה אחרי שהמצב נשמר. */}
                    <ActionForm key={r.work} action={update.bind(null, r.id, r.work)} submit="שמירה" className="row" quiet>
                      <label><span className="sr-only">מצב הטיפול בממצא של {r.customer}</span><select name="work" defaultValue={r.work}>
                        {WORK.map((w) => <option key={w} value={w}>{WORK_TEXT[w]}</option>)}
                      </select></label>
                    </ActionForm>
                    {r.closed_at && <div className="muted">נסגר ב-{dateTime(r.closed_at)}</div>}
                  </>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        )}
        {rows.length === LIST_LIMIT && <p className="muted">מוצגים {LIST_LIMIT} הראשונים. אפשר לצמצם בסינון.</p>}
      </div>
    </>
  );
}
