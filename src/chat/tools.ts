import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { date, dateTime, label } from "@/app/labels";
import { getCase, listFailures, listFindings, listMissing, MISSING_KINDS, searchCustomers, type CaseRow } from "@/cases/repository";
import { withUser, type Tx, type UserContext } from "@/db/context";

/**
 * הרשימה הסגורה של מה שסוכן ה-AI יכול לעשות. כל כלי רץ בעסקה קצרה משלו עם זהות העובד, והמסד מסנן.
 * שני הכלים האחרונים רק שומרים פעולה שממתינה ללחיצה של העובד. הם לא מבצעים אותה.
 */

export const DRAFT_LIMIT = 1000;
const MAX_ACTIONS = 3;

export type ToolRun = {
  ctx: UserContext; conversationId: string; questionId: string;
  /** לקוחות שהנתונים שלהם הגיעו למודל בתשובה הזו. */
  customers: Set<string>;
};
type Tool = { description: string; status: string; input: z.ZodType; run: (tx: Tx, input: never, run: ToolRun) => Promise<unknown> };
const tool = <S extends z.ZodType>(t: { description: string; status: string; input: S; run: (tx: Tx, input: z.infer<S>, run: ToolRun) => Promise<unknown> }) => t as unknown as Tool;

/** אותה תשובה ללקוח שלא קיים וללקוח שאסור לעובד לראות. */
const NOT_FOUND = { error: "not_found" };
const link = (id: string) => `/customers/${id}`;
const presence = (v: unknown) => (v ? "קיים" : "חסר");

const controlSum = (id: string) => [...id].reduce((sum, d, i) => { const n = +d * (i % 2 ? 2 : 1); return sum + (n > 9 ? n - 9 : n); }, 0);
/** מסתיר ת"ז שנכתבה בתוך טקסט חופשי, כמו תוכן של פנייה. */
export const hideIds = (text: string) => text.replace(/(?<!\d)\d{8}-?\d(?!\d)/g, (m) => (controlSum(m.replace("-", "")) % 10 === 0 ? '[ת"ז הוסתרה]' : m));
const free = (v: unknown, max = 500) => { const text = hideIds(String(v ?? "")); return text.length > max ? `${text.slice(0, max)}… [קוצר]` : text; };

const LATEST = 15;
const latest = (rows: CaseRow[], show: (r: CaseRow) => object) => ({ total: rows.length, shown: rows.slice(0, LATEST).map(show) });

const customerId = z.uuid().describe("customer_id returned by another tool");
const BRANCH = z.enum(["car", "home", "business", "personal", "pension"]);

export const TOOLS: Record<string, Tool> = {
  search_customers: tool({
    description: "Find customers the employee may see, by part of their name. An empty name lists all of them. Returns up to 50 and the total.",
    status: "מחפש לקוחות",
    input: z.object({ name: z.string().max(100) }),
    run: async (tx, { name }, run) => {
      const { rows, total } = await searchCustomers(tx, name, "chat");
      rows.forEach((r) => run.customers.add(r.customer_id));
      return { total, customers: rows.map((r) => ({ customer_id: r.customer_id, name: r.customer, link: link(r.customer_id), agent: r.agent_name ?? "לא שויך" })) };
    },
  }),
  read_case: tool({
    description: "Read one customer's file: which identity and contact details exist, consents, policies, findings, messages and documents. Identity and contact values are never returned, only whether they exist.",
    status: "קורא תיק",
    input: z.object({ customer_id: customerId }),
    run: async (tx, input, run) => {
      const found = await getCase(tx, input.customer_id, "chat");
      if (!found?.full) return NOT_FOUND;
      const { customer, full } = found;
      run.customers.add(customer.id);
      return {
        customer_id: customer.id, name: customer.full_name, link: link(customer.id), agent: customer.agent_name ?? "לא שויך",
        details: {
          phone: presence(customer.phone), email: presence(customer.email), id_number: presence(full.identity?.id_number),
          id_issue_date: presence(full.identity?.id_issue_date), birth_date: presence(full.identity?.birth_date),
          preferred_channel: customer.preferred_channel ? label(customer.preferred_channel) : "לא נבחר",
        },
        consents: latest(full.consents, (r) => ({ kind: label(r.kind), scope: free(r.scope), status: label(r.status), signed: date(r.signed_at), valid_until: date(r.valid_until), revoked: date(r.revoked_at) })),
        policies: latest(full.policies, (r) => ({
          insurer: r.insurer, branch: label(r.branch), number: r.policy_number ?? "לא ידוע", coverages: r.coverages === "[]" ? "לא ידוע" : free(r.coverages, 3000),
          premium_monthly: r.premium_monthly ?? "לא ידוע", starts: date(r.starts_on) || "לא ידוע", ends: date(r.ends_on) || "לא ידוע",
          source: label(r.source), fetched: dateTime(r.fetched_at),
        })),
        findings: latest(full.findings, (r) => ({
          finding_id: r.id, kind: label(r.kind), branch: label(r.branch), reason: free(r.reason), source: free(r.source), decision: label(r.decision), outcome: r.outcome ? label(r.outcome) : null,
        })),
        messages: latest(full.communications, (r) => ({
          channel: label(r.channel), direction: r.direction === "outbound" ? "אל הלקוח" : "מהלקוח", text: free(r.body), status: label(r.status), created: dateTime(r.created_at),
        })),
        documents: latest(full.documents, (r) => ({ kind: label(r.kind), reading: label(r.read_status), received: dateTime(r.created_at) })),
      };
    },
  }),
  list_missing: tool({
    description: "List customers whose file lacks one thing: phone, id_number, id_issue_date or birth_date, or a consent that is signed and still valid: maslaka (מסלקה), policies (פוליסות) or har_habituach (הר הביטוח). Returns up to 50 and the total.",
    status: "בודק מה חסר בתיקים",
    input: z.object({ missing: z.enum(MISSING_KINDS) }),
    run: async (tx, { missing }, run) => {
      const { rows, total } = await listMissing(tx, missing, "chat");
      rows.forEach((r) => run.customers.add(r.customer_id));
      return { total, checked: dateTime(new Date()), customers: rows.map((r) => ({ customer_id: r.customer_id, name: r.customer, link: link(r.customer_id) })) };
    },
  }),
  list_findings: tool({
    description: "List findings (possible duplicate, missing cover, unusual price), most urgent first (priority 1). Filters are optional; decision pending means still open. Returns up to 50 and the total.",
    status: "קורא ממצאים",
    input: z.object({ customer_id: customerId.optional(), decision: z.enum(["pending", "approved", "rejected"]).optional(), branch: BRANCH.optional() }),
    run: async (tx, f, run) => {
      const { rows, total } = await listFindings(tx, { customerId: f.customer_id, decision: f.decision, branch: f.branch }, "chat");
      rows.forEach((r) => run.customers.add(r.customer_id));
      return { total, findings: rows.map((r) => ({
        finding_id: r.id, customer_id: r.customer_id, name: r.customer, link: link(r.customer_id), kind: label(r.kind), branch: label(r.branch), reason: free(r.reason),
        source: free(r.source), priority: r.priority, decision: label(r.decision), outcome: r.outcome ? label(r.outcome) : null, found: dateTime(r.created_at),
      })) };
    },
  }),
  list_failures: tool({
    description: "List background tasks that failed, or that failed and will be tried again automatically, with the reason. Returns up to 50 and the total.",
    status: "קורא כשלים",
    input: z.object({ customer_id: customerId.optional() }),
    run: async (tx, input, run) => {
      const { rows, total } = await listFailures(tx, input.customer_id, "chat");
      rows.forEach((r) => run.customers.add(r.customer_id));
      return { total, tasks: rows.map((r) => ({
        task_id: r.id, customer_id: r.customer_id, name: r.customer, link: link(r.customer_id), task: label(r.kind), reason: free(r.reason), attempts: r.attempts,
        state: r.status === "failed" ? "נכשלה, דורשת טיפול" : `תנוסה שוב ב-${dateTime(r.run_at)}`, created: dateTime(r.created_at),
      })) };
    },
  }),
  prepare_draft_message: tool({
    description: "Prepare a draft message to a customer. This only shows the employee a card; nothing is saved to the file until they approve it there, and even then it is saved as a draft and not sent. Use only when the employee asked for a message. If it is about a finding, pass finding_id.",
    status: "מכין טיוטה",
    input: z.object({
      customer_id: customerId, channel: z.enum(["whatsapp", "sms", "email"]), text: z.string().trim().min(1).max(DRAFT_LIMIT),
      finding_id: z.uuid().optional().describe("finding_id returned by another tool"),
    }),
    run: async (tx, d, run) => {
      const ok = (await tx.query(
        "select app.can_view_case($1) and ($2::uuid is null or exists (select from findings where id = $2 and customer_id = $1)) as ok", [d.customer_id, d.finding_id ?? null])).rows[0].ok;
      return ok ? propose(tx, run, d.customer_id, "draft_message", { channel: d.channel, body: d.text, findingId: d.finding_id }) : NOT_FOUND;
    },
  }),
  prepare_task_retry: tool({
    description: "Prepare another attempt of a failed background task. This only shows the employee a card; the task runs only if they approve it there. Use only when the employee asked to try again.",
    status: "מכין ניסיון חוזר",
    input: z.object({ task_id: z.uuid().describe("task_id returned by list_failures") }),
    run: async (tx, { task_id }, run) => {
      const job = (await tx.query("select kind, customer_id from jobs where id = $1 and status = 'failed' and app.can_view_case(customer_id)", [task_id])).rows[0];
      return job ? propose(tx, run, job.customer_id, "retry_job", { jobId: task_id, job: job.kind }) : NOT_FOUND;
    },
  }),
};

async function propose(tx: Tx, run: ToolRun, customer: string, kind: string, payload: object) {
  const waiting = (await tx.query("select from chat_actions where message_id = $1 and status = 'pending'", [run.questionId])).rowCount ?? 0;
  if (waiting >= MAX_ACTIONS) return { error: `at most ${MAX_ACTIONS} cards per question` };
  await tx.query("insert into chat_actions (agency_id, conversation_id, message_id, customer_id, kind, payload) values ($1, $2, $3, $4, $5, $6)",
    [run.ctx.agencyId, run.conversationId, run.questionId, customer, kind, JSON.stringify(payload)]);
  run.customers.add(customer);
  return { status: "waiting_for_employee_approval" };
}

export const toolDefinitions: Anthropic.Tool[] = Object.entries(TOOLS).map(([name, t]) => {
  const schema = z.toJSONSchema(t.input) as Record<string, unknown>;
  delete schema.$schema;
  return { name, description: t.description, input_schema: schema as Anthropic.Tool["input_schema"] };
});

/** מריץ כלי שהמודל ביקש. קלט לא תקין חוזר אליו כשגיאה, בלי להגיע למסד. */
export async function runTool(name: string, input: unknown, run: ToolRun): Promise<{ content: string; is_error?: true }> {
  const t = Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined;
  if (!t) return { content: "Unknown tool.", is_error: true };
  const parsed = t.input.safeParse(input);
  if (!parsed.success) return { content: `Invalid input: ${z.prettifyError(parsed.error)}`, is_error: true };
  return { content: JSON.stringify(await withUser(run.ctx, (tx) => t.run(tx, parsed.data as never, run))) };
}
