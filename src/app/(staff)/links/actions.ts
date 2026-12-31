"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isUuid, requireUser } from "@/auth/session";
import { withUser } from "@/db/context";
import { LINK_ROLES, LinkError, parseLink, saveLink, setLinkActive } from "@/links/links";
import type { FormState } from "../../form";

export async function save(id: string | null, _: FormState, data: FormData): Promise<FormState> {
  const { ctx } = await requireUser(...LINK_ROLES);
  if (id !== null && !isUuid(id)) return { error: "הקישור לא נמצא." };
  let saved: string;
  try {
    const link = parseLink(data);
    saved = await withUser(ctx, (tx) => saveLink(tx, ctx, id, link));
  } catch (error) {
    if (error instanceof LinkError) return { error: error.message };
    throw error;
  }
  revalidatePath("/links");
  redirect(`/links?saved=${saved}`);
}

export async function setActive(id: string, active: boolean): Promise<FormState> {
  const { ctx } = await requireUser(...LINK_ROLES);
  if (!isUuid(id) || !(await withUser(ctx, (tx) => setLinkActive(tx, id, active === true)))) return { error: "הקישור לא נמצא." };
  revalidatePath("/links");
  return {};
}
