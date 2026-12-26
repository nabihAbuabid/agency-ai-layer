import { revalidatePath } from "next/cache";
import { z } from "zod";
import { inviteUser } from "@/auth/service";
import { requireUser } from "@/auth/session";
import { withUser } from "@/db/context";
import { env } from "@/env";
import { ActionForm, type FormState } from "../../form";
import { ROLE, USER_STATUS } from "../../labels";

const link = (token: string) => new URL(`/invite/${token}`, env("APP_URL")).toString();
const newUser = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()), full_name: z.string().trim().min(2).max(100),
  role: z.enum(["owner", "agent", "referent", "billing"]),
});

async function add(_: FormState, data: FormData): Promise<FormState> {
  "use server";
  const { ctx } = await requireUser("owner");
  const input = newUser.safeParse(Object.fromEntries(data));
  if (!input.success) return { error: "צריך למלא שם, מייל תקין ותפקיד." };
  try {
    const id = await withUser(ctx, async (tx) => (await tx.query(
      "insert into users (agency_id, email, full_name, role) values ($1, $2, $3, $4) returning id",
      [ctx.agencyId, input.data.email, input.data.full_name, input.data.role])).rows[0].id);
    const token = await inviteUser(ctx, id);
    revalidatePath("/staff");
    return { link: link(token) };
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return { error: "המייל הזה כבר רשום במערכת." };
    throw error;
  }
}

async function reset(id: string): Promise<FormState> {
  "use server";
  const { user, ctx } = await requireUser("owner");
  if (id === user.id) return { error: "אי אפשר לאפס את הכניסה של עצמך." };
  const token = await inviteUser(ctx, z.uuid().parse(id));
  revalidatePath("/staff");
  return { link: link(token) };
}

async function disable(id: string): Promise<FormState> {
  "use server";
  const { user, ctx } = await requireUser("owner");
  if (id === user.id) return { error: "אי אפשר להשבית את עצמך." };
  await withUser(ctx, (tx) => tx.query("update users set status = 'disabled' where id = $1", [z.uuid().parse(id)]));
  revalidatePath("/staff");
  return {};
}

export default async function StaffPage() {
  const { user, ctx } = await requireUser("owner");
  const staff = await withUser(ctx, async (tx) => (await tx.query<{
    id: string; email: string; full_name: string; role: keyof typeof ROLE; status: keyof typeof USER_STATUS;
  }>("select id, email, full_name, role, status from users order by full_name")).rows);
  return (
    <>
      <h1>עובדים</h1>
      <section className="card"><h2>הוספת עובד</h2>
        <ActionForm action={add} submit="הוספה ויצירת קישור" className="row">
          <label>שם מלא<input name="full_name" required /></label>
          <label>מייל<input name="email" type="email" className="ltr" required /></label>
          <label>תפקיד<select name="role" defaultValue="agent">
            {(["agent", "referent", "billing", "owner"] as const).map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}
          </select></label>
        </ActionForm>
      </section>
      <div className="card"><table>
        <thead><tr><th>שם</th><th>מייל</th><th>תפקיד</th><th>מצב</th><th>פעולות</th></tr></thead>
        <tbody>{staff.map((s) => (
          <tr key={s.id}><td>{s.full_name}</td><td><span className="ltr">{s.email}</span></td><td>{ROLE[s.role]}</td><td>{USER_STATUS[s.status]}</td>
            <td>{s.id !== user.id && <div className="row">
              <ActionForm action={reset.bind(null, s.id)} submit={s.status === "active" ? "איפוס כניסה" : "קישור חדש"} />
              {s.status !== "disabled" && <ActionForm action={disable.bind(null, s.id)} submit="השבתה" />}
            </div>}</td></tr>
        ))}</tbody>
      </table></div>
    </>
  );
}
