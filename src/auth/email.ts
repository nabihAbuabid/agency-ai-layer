import { env } from "@/env";

/** שולח מייל דרך Resend, כי Railway חוסם SMTP. בפיתוח בלי מפתח, ההודעה מודפסת לטרמינל ולא נשלחת. */
export async function sendEmail(to: string, subject: string, text: string): Promise<void> {
  if (process.env.NODE_ENV === "development" && !process.env.RESEND_API_KEY) {
    console.log(`[Email, not sent] ${text}`);
    return;
  }
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env("RESEND_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env("EMAIL_FROM"), to: [to], subject, text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (response.ok) return;
  // רק שם השגיאה: הטקסט של Resend עלול לכלול כתובת מייל.
  const { name } = (await response.json().catch(() => ({}))) as { name?: string };
  throw new Error(`Resend rejected the message: HTTP ${response.status}, ${name ?? "unknown"}`);
}
