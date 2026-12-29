import { z } from "zod";
import { currentSession } from "@/auth/session";
import { ask, type ChatEvent } from "@/chat/engine";

const body = z.union([
  z.strictObject({ question: z.string().trim().min(1).max(2000), conversationId: z.uuid().optional(), customerId: z.uuid().optional() }),
  z.strictObject({ retry: z.uuid() }),
]);

const refuse = (status: number, message: string) => Response.json({ message }, { status });

/** שורת JSON לכל אירוע. התשובה ממשיכה להיכתב ולהישמר גם אם העובד סגר את הדף. */
export async function POST(request: Request) {
  // דורש JSON, כדי שטופס מאתר אחר לא יוכל לשלוח שאלה.
  if (!request.headers.get("content-type")?.startsWith("application/json")) return refuse(415, "הבקשה לא תקינה.");
  const session = await currentSession();
  if (!session) return refuse(401, "הכניסה פגה. צריך להיכנס שוב.");
  if (!["owner", "agent", "referent"].includes(session.user.role)) return refuse(403, "אין לך גישה לצ'אט.");
  const input = body.safeParse(await request.json().catch(() => null));
  if (!input.success) return refuse(400, "השאלה ריקה או ארוכה מ-2,000 תווים.");

  let open = true;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: ChatEvent) => { if (open) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); };
      await ask(session.ctx, input.data, emit);
      if (open) controller.close();
    },
    cancel() { open = false; },
  });
  // no-transform: דחיסה הייתה מעכבת את ההזרמה.
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" } });
}
