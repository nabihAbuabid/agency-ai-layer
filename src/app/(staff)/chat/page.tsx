import { notFound } from "next/navigation";
import { isUuid, requireUser } from "@/auth/session";
import { listConversations } from "@/chat/store";
import { withUser } from "@/db/context";
import { ChatView } from "./view";

export default async function NewChatPage({ searchParams }: { searchParams: Promise<{ customer?: string | string[] }> }) {
  const { ctx } = await requireUser("owner", "agent", "referent");
  const id = (await searchParams).customer;
  if (id !== undefined && (typeof id !== "string" || !isUuid(id))) notFound();
  const { conversations, customer } = await withUser(ctx, async (tx) => ({
    conversations: await listConversations(tx),
    customer: id ? (await tx.query<{ id: string; name: string }>("select id, full_name as name from customers where id = $1 and app.can_view_case(id)", [id])).rows[0] : undefined,
  }));
  if (id && !customer) notFound();
  return <ChatView conversations={conversations} customer={customer} />;
}
