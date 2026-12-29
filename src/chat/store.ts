import type { Tx, UserContext } from "@/db/context";

/** שמירת השיחות. מי רואה מה נקבע במסד (0008), ולכן אין כאן סינון לפי עובד. */

export const DAILY_QUESTIONS = 100;
/** שאלה שלא הסתיימה אחרי הזמן הזה נחשבת תקועה, למשל כי השרת הופעל מחדש. ארוך מ-TURN_TIMEOUT_MS. */
const STUCK = "interval '5 minutes'";

export type ChatErrorCode = "NOT_CONFIGURED" | "NOT_FOUND" | "BUSY" | "LIMIT" | "MODEL" | "REFUSED" | "TOO_LONG";
const MESSAGES: Record<ChatErrorCode, string> = {
  NOT_CONFIGURED: "הצ'אט עוד לא הופעל, כי חסר מפתח תקין למודל.",
  NOT_FOUND: "השיחה לא נמצאה. ייתכן שנמחקה או שפג תוקפה.",
  BUSY: "הסוכן עדיין עונה על השאלה הקודמת בשיחה הזו.",
  LIMIT: `הגעת למכסה של ${DAILY_QUESTIONS} שאלות ליום.`,
  MODEL: "המודל לא זמין כרגע. השאלה נשמרה, ואפשר לנסות שוב.",
  REFUSED: "המודל לא ענה על השאלה הזו. אפשר לנסח אותה אחרת.",
  TOO_LONG: "התשובה ארכה יותר מדי ונעצרה. אפשר לנסות שאלה ממוקדת יותר.",
};
export class ChatError extends Error {
  constructor(readonly code: ChatErrorCode) { super(MESSAGES[code]); this.name = "ChatError"; }
}

export type Conversation = { id: string; customer_id: string | null; customer: string | null; title: string | null; created_at: Date; delete_after: Date };
export type Message = { id: string; author: "user" | "ai"; body: string; status: "pending" | "done" | "failed"; customers: { id: string; name: string }[]; created_at: Date };
export type Action = {
  id: string; message_id: string; customer_id: string; customer: string; status: "pending" | "done" | "cancelled" | "failed"; decided_at: Date | null;
} & ({ kind: "draft_message"; payload: { channel: string; body: string; findingId?: string } } | { kind: "retry_job"; payload: { jobId: string; job: string } });

// הכותרת היא השאלה הראשונה שעדיין מותר לראות, ולכן אין עותק שלה בטבלת השיחות.
const CONVERSATION = `select v.id, v.customer_id, c.full_name as customer, v.created_at, v.delete_after,
  (select left(m.body, 80) from chat_messages m where m.conversation_id = v.id and m.author = 'user' order by m.seq limit 1) as title
  from chat_conversations v left join customers c on c.id = v.customer_id`;

export const listConversations = async (tx: Tx): Promise<Conversation[]> =>
  (await tx.query<Conversation>(`${CONVERSATION} order by v.created_at desc limit 50`)).rows;

export async function getConversation(tx: Tx, id: string): Promise<{ conversation: Conversation; messages: Message[]; actions: Action[] } | null> {
  const conversation = (await tx.query<Conversation>(`${CONVERSATION} where v.id = $1`, [id])).rows[0];
  if (!conversation) return null;
  const messages = (await tx.query<Message>(
    `select m.id, m.author, m.body, m.created_at,
            case when m.status = 'pending' and m.asked_at < now() - ${STUCK} then 'failed' else m.status end as status,
            coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.full_name) order by c.full_name)
                      from customers c where c.id = any(m.customer_ids)), '[]') as customers
     from chat_messages m where m.conversation_id = $1 order by m.seq`, [id])).rows;
  // פעולה מוצגת רק אם התשובה הושלמה.
  const actions = (await tx.query<Action>(
    `select a.id, a.message_id, a.customer_id, c.full_name as customer, a.kind, a.payload, a.status, a.decided_at
     from chat_actions a join customers c on c.id = a.customer_id join chat_messages m on m.id = a.message_id and m.status = 'done'
     where a.conversation_id = $1 order by a.created_at`, [id])).rows;
  return { conversation, messages, actions };
}

export const deleteConversation = async (tx: Tx, id: string) => (await tx.query("delete from chat_conversations where id = $1", [id])).rowCount === 1;

export type Ask = { question: string; conversationId?: string; customerId?: string } | { retry: string };
export type Turn = {
  conversationId: string; questionId: string; question: string;
  customer: { id: string; name: string } | null; history: { author: "user" | "ai"; body: string }[];
};

/** שומר את השאלה לפני שפונים למודל, כדי שתקלה לא תאבד אותה. */
export async function startTurn(tx: Tx, ctx: UserContext, ask: Ask): Promise<Turn> {
  let conversationId: string, questionId: string, question: string;
  if ("retry" in ask) {
    // רק השאלה האחרונה, כדי שהתשובה תופיע מיד אחריה.
    const old = (await tx.query(`select id, conversation_id, body from chat_messages m where id = $1 and author = 'user' and status <> 'done'
      and not exists (select from chat_messages n where n.conversation_id = m.conversation_id and n.seq > m.seq)`, [ask.retry])).rows[0];
    if (!old) throw new ChatError("NOT_FOUND");
    [conversationId, questionId, question] = [old.conversation_id, old.id, old.body];
  } else {
    question = ask.question;
    if (ask.conversationId) conversationId = ask.conversationId;
    else {
      if (ask.customerId && !(await tx.query("select app.can_view_case($1) as ok", [ask.customerId])).rows[0].ok) throw new ChatError("NOT_FOUND");
      conversationId = (await tx.query("insert into chat_conversations (agency_id, user_id, customer_id) values ($1, $2, $3) returning id",
        [ctx.agencyId, ctx.userId, ask.customerId ?? null])).rows[0].id;
    }
    questionId = "";
  }
  // הנעילה מונעת שתי שאלות במקביל באותה שיחה.
  await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [conversationId]);
  const conversation = (await tx.query<Conversation>(`${CONVERSATION} where v.id = $1`, [conversationId])).rows[0];
  if (!conversation) throw new ChatError("NOT_FOUND");
  await tx.query(`update chat_messages set status = 'failed' where conversation_id = $1 and status = 'pending' and asked_at < now() - ${STUCK}`, [conversationId]);
  if ((await tx.query("select from chat_messages where conversation_id = $1 and status = 'pending'", [conversationId])).rowCount) throw new ChatError("BUSY");
  if (!(await tx.query("select app.chat_take_question($1) as ok", [DAILY_QUESTIONS])).rows[0].ok) throw new ChatError("LIMIT");

  const history = (await tx.query<Turn["history"][number]>(
    `select author, body from (select author, body, seq from chat_messages where conversation_id = $1 and status = 'done' order by seq desc limit 20) h order by seq`,
    [conversationId])).rows;
  if (questionId) {
    const again = await tx.query("update chat_messages set status = 'pending', asked_at = now() where id = $1 and status = 'failed'", [questionId]);
    if (!again.rowCount) throw new ChatError("BUSY");
    await tx.query("update chat_actions set status = 'cancelled' where message_id = $1 and status = 'pending'", [questionId]);
  } else {
    questionId = (await tx.query("insert into chat_messages (agency_id, conversation_id, author, body, status) values ($1, $2, 'user', $3, 'pending') returning id",
      [ctx.agencyId, conversationId, question])).rows[0].id;
  }
  const customer = conversation.customer_id ? { id: conversation.customer_id, name: conversation.customer! } : null;
  return { conversationId, questionId, question, customer, history };
}

export async function finishTurn(tx: Tx, ctx: UserContext, turn: Turn, answer: string, customerIds: string[]): Promise<void> {
  const { rowCount } = await tx.query("update chat_messages set status = 'done', customer_ids = $2 where id = $1 and status = 'pending'", [turn.questionId, customerIds]);
  if (!rowCount) throw new ChatError("NOT_FOUND");
  await tx.query("insert into chat_messages (agency_id, conversation_id, author, body, customer_ids, status) values ($1, $2, 'ai', $3, $4, 'done')",
    [ctx.agencyId, turn.conversationId, answer, customerIds]);
}

export const failTurn = (tx: Tx, turn: Turn) =>
  tx.query("update chat_messages set status = 'failed' where id = $1 and status = 'pending'", [turn.questionId]);
