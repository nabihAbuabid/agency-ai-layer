import { revalidatePath } from "next/cache";
import Link from "next/link";
import { requireUser } from "@/auth/session";
import { getSettings, listAgents, parseSettings, saveSettings } from "@/cases/worklist";
import { withUser } from "@/db/context";
import { ActionForm, type FormState } from "../../../form";
import { label } from "../../../labels";

const PRIORITIES = [["priority_missing", "missing"], ["priority_duplicate", "duplicate"], ["priority_price", "price"]] as const;
const PRIORITY_TEXT = ["1, הכי דחוף", "2", "3", "4", "5, הכי פחות דחוף"];

async function save(_: FormState, data: FormData): Promise<FormState> {
  "use server";
  const { ctx } = await requireUser("owner");
  const rows = parseSettings(data);
  if (!rows) return { error: "הבחירה לא תקינה." };
  if (!(await withUser(ctx, (tx) => saveSettings(tx, ctx, rows)))) return { error: "אחד הסוכנים שנבחרו כבר לא פעיל. צריך לבחור סוכן אחר." };
  revalidatePath("/worklist", "layout");
  return { notice: "נשמר. הממצאים שעוד לא נסגרו עודכנו." };
}

export default async function SettingsPage() {
  const { ctx } = await requireUser("owner");
  const { settings, agents } = await withUser(ctx, async (tx) => ({ settings: await getSettings(tx), agents: await listAgents(tx) }));
  return (
    <>
      <h1>סוכנים ועדיפויות</h1>
      <p><Link href="/worklist" prefetch={false}>חזרה לרשימת העבודה</Link></p>
      <p>ממצא שאושר עובר לסוכן של התחום. בתחום בלי סוכן הוא עובר לסוכן המטפל של הלקוח. סוכן שקיבל ממצא רואה את כל התיק של אותו לקוח.</p>
      <div className="card">
        {/* המפתח טוען מחדש את הערכים שנשמרו. */}
        <ActionForm action={save} submit="שמירה">
          <table key={JSON.stringify(settings)}>
            <thead><tr><th>תחום</th><th>סוכן</th>{PRIORITIES.map(([, kind]) => <th key={kind}>עדיפות: {label(kind)}</th>)}</tr></thead>
            <tbody>{settings.map((s) => (
              <tr key={s.branch}>
                <th scope="row">{label(s.branch)}</th>
                <td className="decision"><label><span className="mobile-label">סוכן</span><select name={`agent_id.${s.branch}`} aria-label={`סוכן, ${label(s.branch)}`} defaultValue={s.agent_id ?? ""}>
                  <option value="">הסוכן המטפל של הלקוח</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.full_name}</option>)}
                </select></label></td>
                {PRIORITIES.map(([field, kind]) => (
                  <td key={field}><label><span className="mobile-label">עדיפות: {label(kind)}</span><select name={`${field}.${s.branch}`} aria-label={`עדיפות ${label(kind)}, ${label(s.branch)}`} defaultValue={s[field]}>
                    {PRIORITY_TEXT.map((text, i) => <option key={text} value={i + 1}>{text}</option>)}
                  </select></label></td>
                ))}
              </tr>
            ))}</tbody>
          </table>
        </ActionForm>
      </div>
    </>
  );
}
