import { revalidatePath } from "next/cache";
import Link from "next/link";
import { redirect } from "next/navigation";
import { isUuid, requireUser } from "@/auth/session";
import { decideAction } from "@/chat/actions";
import { chatConfigured } from "@/chat/engine";
import { deleteConversation, type Action, type Conversation, type Message } from "@/chat/store";
import { withUser } from "@/db/context";
import { Answer } from "../../answer";
import { ActionForm, type FormState } from "../../form";
import { date, dateTime, label } from "../../labels";
import { Ask } from "./ask";

async function decide(id: string, conversationId: string, _: FormState, data: FormData): Promise<FormState> {
  "use server";
  const { ctx } = await requireUser("owner", "agent", "referent");
  const choice = data.get("choice");
  if (!isUuid(id) || !isUuid(conversationId) || (choice !== "approve" && choice !== "cancel")) return { error: "הבקשה לא תקינה." };
  const result = await withUser(ctx, (tx) => decideAction(tx, ctx, id, choice === "approve"));
  revalidatePath(`/chat/${conversationId}`);
  return result ? {} : { error: "הפעולה כבר הוכרעה, או שאין לך יותר גישה לתיק." };
}

async function remove(id: string) {
  "use server";
  const { ctx } = await requireUser("owner", "agent", "referent");
  if (isUuid(id)) await withUser(ctx, (tx) => deleteConversation(tx, id));
  redirect("/chat");
}

function ActionCard({ action, conversationId }: { action: Action; conversationId: string }) {
  const customer = <Link href={`/customers/${action.customer_id}`} prefetch={false}>{action.customer}</Link>;
  const draft = action.kind === "draft_message";
  const result = {
    done: draft ? "הטיוטה נשמרה בתיק. היא לא נשלחה." : "המשימה חזרה לתור.",
    cancelled: "בוטל.", failed: "לא בוצע, כי המשימה כבר טופלה בינתיים.",
  };
  return (
    <section className="action" aria-label="פעולה לאישור">
      <strong>{draft ? "טיוטת פנייה" : "ניסיון חוזר"}</strong>, {customer}
      {action.kind === "draft_message"
        ? <><div className="muted">{label(action.payload.channel)}{action.payload.findingId && ", על ממצא בתיק"}</div><blockquote>{action.payload.body}</blockquote></>
        : <p>{label(action.payload.job)}</p>}
      {action.status === "pending"
        ? <ActionForm action={decide.bind(null, action.id, conversationId)}
            submit={[{ value: "approve", text: draft ? "שמירה כטיוטה" : "לנסות שוב" }, { value: "cancel", text: "ביטול", quiet: true }]} />
        : <p className="muted" role="status">{result[action.status]} {dateTime(action.decided_at)}</p>}
    </section>
  );
}

const SHOWN = 5;
function Files({ customers }: { customers: Message["customers"] }) {
  if (!customers.length) return null;
  return <p className="muted">לפי התיקים: {customers.slice(0, SHOWN).map((c, i) => (
    <span key={c.id}>{i > 0 && ", "}<Link href={`/customers/${c.id}`} prefetch={false}>{c.name}</Link></span>
  ))}{customers.length > SHOWN && ` ועוד ${customers.length - SHOWN}`}</p>;
}

export function ChatView({ conversations, open, customer }: {
  conversations: Conversation[]; open?: { conversation: Conversation; messages: Message[]; actions: Action[] }; customer?: { id: string; name: string };
}) {
  const about = open?.conversation.customer_id ? { id: open.conversation.customer_id, name: open.conversation.customer! } : customer;
  const last = open?.messages.at(-1);
  return (
    <>
      <h1>צ&apos;אט עם סוכן ה-AI</h1>
      <div className="chat">
        <aside className="card" aria-label="שיחות">
          <Link href="/chat" prefetch={false}>שיחה חדשה</Link>
          {conversations.length > 0 && <ul>{conversations.map((c) => (
            <li key={c.id}><Link href={`/chat/${c.id}`} prefetch={false} aria-current={c.id === open?.conversation.id ? "page" : undefined}>
              {c.title ?? "שיחה"}<br /><span className="muted">{[c.customer, date(c.created_at)].filter(Boolean).join(", ")}</span></Link></li>
          ))}</ul>}
        </aside>
        <section aria-label="השיחה">
          {about && <p>שיחה על התיק של <Link href={`/customers/${about.id}`} prefetch={false}>{about.name}</Link></p>}
          {!open && <p className="muted">אפשר לשאול על התיקים שלך. למשל: &quot;לאילו לקוחות חסרה הרשאה למסלקה?&quot; או &quot;מה הממצאים הפתוחים?&quot;. התשובות מבוססות על מה ששמור במערכת. אין צורך לכתוב מספר תעודת זהות.</p>}
          {open?.messages.map((m, i) => m.author === "user"
            ? <div key={m.id} className="bubble mine">{m.body}</div>
            : <div key={m.id}>
                <div className="bubble"><Answer text={m.body} /><Files customers={m.customers} /></div>
                {/* תשובה באה תמיד מיד אחרי השאלה שלה. */}
                {open.actions.filter((a) => a.message_id === open.messages[i - 1]?.id).map((a) => <ActionCard key={a.id} action={a} conversationId={open.conversation.id} />)}
              </div>)}
          {chatConfigured()
            ? <Ask key={open?.conversation.id ?? "new"} conversationId={open?.conversation.id} customerId={customer?.id} waiting={last?.status === "pending"}
                failed={last?.status === "failed" ? { id: last.id, question: last.body } : undefined} />
            : <p className="warn">הצ&apos;אט עוד לא הופעל, כי חסר מפתח למודל.</p>}
          {open && <form action={remove.bind(null, open.conversation.id)} className="row">
            <span className="muted">השיחה תימחק לבד ב-{date(open.conversation.delete_after)}.</span><button className="quiet">מחיקת השיחה</button>
          </form>}
        </section>
      </div>
    </>
  );
}
