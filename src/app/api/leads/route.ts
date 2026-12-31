import { checkDetails, createLead, LeadError, saveFamily } from "@/leads/leads";
import { readBody } from "../read-body";

const refuse = (status: number, message: string) => Response.json({ message }, { status });

/** הטופס הציבורי. אין כאן כניסה: מי שיש לו קישור פעיל יכול לשלוח, ולקרוא אי אפשר דרך כאן כלום. */
async function handle(request: Request, save: (body: Record<string, unknown>) => Promise<void>) {
  // דורש כותרת שטופס מאתר אחר לא יכול לשלוח.
  if (request.headers.get("content-type") !== "application/json") return refuse(415, "הבקשה לא תקינה.");
  try {
    const raw = await readBody(request, 50_000);
    if (!raw) return refuse(413, "הטופס ארוך מדי.");
    let body: unknown;
    try { body = JSON.parse(raw.toString("utf8")); } catch { return refuse(400, "הבקשה לא תקינה."); }
    if (typeof body !== "object" || body === null) return refuse(400, "הבקשה לא תקינה.");
    await save(body as Record<string, unknown>);
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof LeadError) return refuse(error.status, error.message);
    // רק קוד השגיאה: הודעה של המסד עלולה להכיל את הפרטים שהלקוח מילא.
    console.error("Lead form failed", (error as { code?: string }).code ?? (error instanceof Error ? error.name : "unknown"));
    return refuse(500, "הפרטים לא נשמרו בגלל תקלה. אפשר לנסות שוב.");
  }
}

export const POST = (request: Request) => handle(request, async (b) => {
  // שדה שאנשים לא רואים. מי שמילא אותו הוא תוכנה, והיא מקבלת תשובה רגילה בלי שנשמר כלום.
  if (b.website) return;
  // בדיקה בלבד, לפני שהלקוח ממשיך לשלב הבא. לא נשמר כלום.
  if (b.check === true) return void checkDetails(b.details);
  await createLead(b.token, b.key, b.details);
});
export const PUT = (request: Request) => handle(request, (b) => saveFamily(b.key, b.family));
