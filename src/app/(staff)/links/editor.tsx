import Link from "next/link";
import { requireUser } from "@/auth/session";
import { withUser } from "@/db/context";
import { LEAD_TYPES, LINK_ROLES, linkStaff, listLinks, SOURCES, type LinkRow } from "@/links/links";
import { ActionForm } from "../../form";
import { save } from "./actions";
import { LinkFields } from "./fields";

/** הטופס לקישור חדש ולעריכה. מקור שכבר השתמשו בו מוצע שוב, כדי שאותו מקום לא יירשם בשני שמות. */
export async function LinkEditor({ link }: { link: LinkRow | null }) {
  const { user, ctx } = await requireUser(...LINK_ROLES);
  const { staff, links } = await withUser(ctx, async (tx) => ({ staff: await linkStaff(tx, ctx), links: await listLinks(tx) }));
  const keep = (options: typeof staff.handlers, id?: string | null) =>
    !id || options.some((o) => o.id === id) ? options : [...options, { id, full_name: "עובד לא פעיל", role: "agent" as const }];
  const used = (base: string[], values: (string | null)[]) => [...new Set([...base, ...values.filter((v) => v !== null)])];
  return (
    <div className="card link-form">
      <ActionForm action={save.bind(null, link?.id ?? null)} submit={link ? "שמירה" : "יצירת קישור"}>
        <LinkFields agency={user.agencyName ?? ""} link={link ?? { manager_id: user.id, license_holder_id: user.id }}
          sources={used(SOURCES, links.map((l) => l.source))} leadTypes={used(LEAD_TYPES, links.map((l) => l.lead_type))}
          staff={{ managers: keep(staff.managers, link?.manager_id), licensed: keep(staff.licensed, link?.license_holder_id), handlers: keep(staff.handlers, link?.handler_id) }} />
      </ActionForm>
      <p><Link href="/links" prefetch={false}>חזרה לרשימה בלי לשמור</Link></p>
    </div>
  );
}
