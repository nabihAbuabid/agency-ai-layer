import { notFound } from "next/navigation";
import { isUuid, requireUser } from "@/auth/session";
import { getConversation, listConversations } from "@/chat/store";
import { withUser } from "@/db/context";
import { ChatView } from "../view";

export default async function ChatPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireUser("owner", "agent", "referent");
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { conversations, open } = await withUser(ctx, async (tx) => ({ conversations: await listConversations(tx), open: await getConversation(tx, id) }));
  if (!open) notFound();
  return <ChatView conversations={conversations} open={open} />;
}
