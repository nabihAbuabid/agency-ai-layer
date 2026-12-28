import { env } from "@/env";

/** שולח מסרון דרך Twilio. בפיתוח בלי חשבון, ההודעה מודפסת לטרמינל ולא נשלחת. */
export async function sendSms(to: string, body: string): Promise<void> {
  if (process.env.NODE_ENV === "development" && !process.env.TWILIO_ACCOUNT_SID) {
    console.log(`[SMS, not sent] ${body}`);
    return;
  }
  const sid = env("TWILIO_ACCOUNT_SID");
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${sid}:${env("TWILIO_AUTH_TOKEN")}`).toString("base64")}` },
    body: new URLSearchParams({ To: to, From: env("TWILIO_FROM"), Body: body }),
    signal: AbortSignal.timeout(10_000),
  });
  if (response.ok) return;
  // רק מספר השגיאה: הטקסט של Twilio כולל את מספר הטלפון.
  const { code } = (await response.json().catch(() => ({}))) as { code?: number };
  throw new Error(`Twilio rejected the message: HTTP ${response.status}, code ${code ?? "unknown"}`);
}
