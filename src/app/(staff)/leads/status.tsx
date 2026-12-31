import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isUuid, requireUser } from "@/auth/session";
import { withUser } from "@/db/context";
import { LEAD_ROLES, LEAD_STATUSES, setLeadStatus, type LeadStatus } from "@/leads/leads";
import { ActionForm, type FormState } from "../../form";
import { LEAD_STATUS } from "../../labels";

async function update(id: string, seen: LeadStatus, _: FormState, data: FormData): Promise<FormState> {
  "use server";
  const { ctx } = await requireUser(...LEAD_ROLES);
  const status = z.enum(LEAD_STATUSES).safeParse(data.get("status")), before = z.enum(LEAD_STATUSES).safeParse(seen);
  if (!isUuid(id) || !status.success || !before.success) return { error: "הבחירה לא תקינה." };
  if (status.data === before.data) return {};
  const saved = await withUser(ctx, (tx) => setLeadStatus(tx, id, before.data, status.data));
  revalidatePath("/leads", "layout");
  return saved ? {} : { error: "מישהו אחר עדכן את הליד בינתיים. כדאי לבדוק מה מופיע עכשיו." };
}

export function StatusForm({ id, status, name }: { id: string; status: LeadStatus; name: string }) {
  // המפתח על הבחירה בלבד: כשהמצב משתנה היא מתעדכנת, והודעת השגיאה של הטופס נשארת.
  return (
    <ActionForm action={update.bind(null, id, status)} submit="שמירה" className="row" quiet>
      <label><span className="sr-only">המצב של {name}</span><select key={status} name="status" defaultValue={status}>
        {LEAD_STATUSES.map((s) => <option key={s} value={s}>{LEAD_STATUS[s]}</option>)}
      </select></label>
    </ActionForm>
  );
}
