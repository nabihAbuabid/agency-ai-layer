import { env } from "@/env";

/** שולח מסרון דרך TextMe. בפיתוח בלי חשבון, ההודעה מודפסת לטרמינל ולא נשלחת. */
export async function sendSms(to: string, body: string): Promise<void> {
  if (process.env.NODE_ENV === "development" && !process.env.TEXTME_API_TOKEN) {
    console.log(`[SMS, not sent] ${body}`);
    return;
  }
  const response = await fetch("https://my.textme.co.il/api", {
    method: "POST",
    headers: { Authorization: `Bearer ${env("TEXTME_API_TOKEN")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ sms: {
      user: { username: env("TEXTME_USERNAME") },
      source: env("TEXTME_SOURCE"),
      destinations: { phone: to.replace(/^\+972/, "") },
      message: body,
    } }),
    signal: AbortSignal.timeout(10_000),
  });
  // TextMe מחזיר HTTP 200 גם כשהשליחה נדחתה, ולכן קובע השדה status, שיכול להגיע גם כמחרוזת.
  const { status } = (await response.json().catch(() => ({}))) as { status?: number | string };
  if (response.ok && status !== undefined && String(status) === "0") return;
  // רק מספר השגיאה: הטקסט של TextMe עלול לכלול את מספר הטלפון.
  throw new Error(`TextMe rejected the message: HTTP ${response.status}, status ${status ?? "unknown"}`);
}
