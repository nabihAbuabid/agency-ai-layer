import { requireUser } from "@/auth/session";
import { LINK_ROLES } from "@/links/links";
import { LinkEditor } from "../editor";

export default async function NewLinkPage() {
  await requireUser(...LINK_ROLES);
  return <><h1>יצירת קישור חדש</h1><LinkEditor link={null} /></>;
}
