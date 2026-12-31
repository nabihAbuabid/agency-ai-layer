import Link from "next/link";
import { redirect } from "next/navigation";
import { logout } from "@/auth/service";
import { requireUser, takeSession } from "@/auth/session";
import type { Role } from "@/db/context";
import { ROLE } from "../labels";

const NAV: [string, string, Role[]][] = [
  ["/", "לקוחות", ["owner", "agent", "referent", "billing", "platform_admin"]],
  ["/worklist", "רשימת עבודה", ["owner", "agent"]],
  ["/chat", "צ'אט", ["owner", "agent", "referent"]],
  ["/leads", "לידים", ["owner", "agent", "referent"]],
  ["/links", "קישורים", ["owner", "agent"]],
  ["/failures", "כשלים", ["owner", "agent", "referent", "platform_admin"]],
  ["/staff", "עובדים", ["owner"]],
  ["/access", "גישת מנהל מערכת", ["owner", "platform_admin"]],
  ["/audit", "יומן פעולות", ["owner", "platform_admin"]],
  ["/agencies", "סוכנויות", ["platform_admin"]],
];

async function leave() {
  "use server";
  const token = await takeSession();
  if (token) await logout(token);
  redirect("/login");
}

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const { user } = await requireUser("owner", "agent", "referent", "billing", "platform_admin");
  return (
    <>
      <header className="top"><div>
        <strong>{user.agencyName ?? "AiDo"}</strong>
        <nav aria-label="ראשי">
          {NAV.filter(([, , roles]) => roles.includes(user.role)).map(([href, text]) => <Link key={href} href={href} prefetch={false}>{text}</Link>)}
        </nav>
        <span className="muted">{user.fullName}, {ROLE[user.role]}</span>
        <form action={leave}><button className="quiet">יציאה</button></form>
      </div></header>
      <main>{children}</main>
    </>
  );
}
