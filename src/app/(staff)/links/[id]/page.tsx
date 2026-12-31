import { notFound } from "next/navigation";
import { isUuid, requireUser } from "@/auth/session";
import { withUser } from "@/db/context";
import { getLink, LINK_ROLES } from "@/links/links";
import { LinkEditor } from "../editor";

export default async function EditLinkPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireUser(...LINK_ROLES);
  const { id } = await params;
  const link = isUuid(id) ? await withUser(ctx, (tx) => getLink(tx, id)) : null;
  if (!link) notFound();
  return <><h1>עריכת קישור: {link.name}</h1><LinkEditor link={link} /></>;
}
