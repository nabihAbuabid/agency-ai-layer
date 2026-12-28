import { sendEmail } from "./email";
import { sendSms } from "./sms";

export type Contact = { email: string; phone: string };
export type Channel = "email" | "sms";

/** איך נשלח קוד האימות. ההחלפה היא בהגדרה אחת, בלי שינוי בקוד או במסד. */
export function codeChannel(): Channel {
  const value = process.env.LOGIN_CODE_CHANNEL || "email";
  if (value !== "email" && value !== "sms") throw new Error("LOGIN_CODE_CHANNEL must be email or sms");
  return value;
}

/** הסיבה לכישלון בשליחה נרשמת בשרת בלי המייל והטלפון, והמשתמש רואה הודעה כללית. */
export async function sendCode(to: Contact, code: string): Promise<"ok" | "send"> {
  // עד 70 תווים: מסרון ארוך יותר בעברית נשלח כשתי הודעות.
  const text = `קוד האימות ל-AiDo: ${code}\nבתוקף ל-5 דקות. לא למסור לאף אחד.`;
  try {
    if (codeChannel() === "sms") await sendSms(to.phone, text);
    else await sendEmail(to.email, "קוד אימות ל-AiDo", text);
    return "ok";
  } catch (error) {
    console.error("Login code not sent:", error instanceof Error ? error.message : error);
    return "send";
  }
}
