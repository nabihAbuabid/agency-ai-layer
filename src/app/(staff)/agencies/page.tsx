import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser, setAdminAgency } from "@/auth/session";
import { withUser } from "@/db/context";

async function choose(id: string) {
  "use server";
  await requireUser("platform_admin");
  await setAdminAgency(z.uuid().parse(id));
  redirect("/failures");
}

export default async function AgenciesPage() {
  const { ctx } = await requireUser("platform_admin");
  const agencies = await withUser(ctx, async (tx) => (await tx.query<{ id: string; name: string }>("select id, name from agencies order by name")).rows);
  return (
    <>
      <h1>סוכנויות</h1>
      <div className="card"><table><tbody>{agencies.map((a) => (
        <tr key={a.id}><td>{a.name}{a.id === ctx.agencyId && " (נבחרה)"}</td>
          <td><form action={choose.bind(null, a.id)}><button className="quiet">תקלות ויומן</button></form></td></tr>
      ))}</tbody></table></div>
    </>
  );
}
