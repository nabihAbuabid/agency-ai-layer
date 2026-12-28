import { afterEach, expect, test, vi } from "vitest";
import { maskPhone, normalizePhone } from "@/auth/phone";
import { sendSms } from "@/auth/sms";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

test("מספר נייד מתקבל בכל צורת כתיבה, ומספר אחר נדחה", () => {
  for (const v of ["0501234567", "050-123-4567", "+972 50-1234567", "972501234567", "00972501234567", "+972 0501234567", "\u200f050 1234567"]) {
    expect(normalizePhone(v), v).toBe("+972501234567");
  }
  for (const v of ["", "050123456", "05012345678", "031234567", "+12025550100", "0050123456", "abc"]) expect(normalizePhone(v), v).toBeNull();
  expect(maskPhone("+972501234567")).not.toContain("123");
});

function twilio(response: Response) {
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC1"); vi.stubEnv("TWILIO_AUTH_TOKEN", "secret"); vi.stubEnv("TWILIO_FROM", "AiDo");
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response);
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

test("ההודעה נשלחת ל-Twilio בפורמט שלו", async () => {
  const fetch = twilio(new Response("{}", { status: 201 }));
  await sendSms("+972501234567", "קוד 123456");
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe("https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json");
  expect((init!.headers as Record<string, string>).Authorization).toBe(`Basic ${btoa("AC1:secret")}`);
  expect(Object.fromEntries(init!.body as URLSearchParams)).toEqual({ To: "+972501234567", From: "AiDo", Body: "קוד 123456" });
});

test("דחייה של Twilio נזרקת עם מספר השגיאה ובלי הטלפון", async () => {
  twilio(Response.json({ code: 21608, message: "The number +972501234567 is unverified" }, { status: 400 }));
  const error = await sendSms("+972501234567", "x").catch((e: Error) => e);
  expect(String(error)).toContain("21608");
  expect(String(error)).not.toContain("97250");
});

test("בלי הגדרות של Twilio השליחה נכשלת, ולא מדפיסה את הקוד", async () => {
  vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("TWILIO_ACCOUNT_SID", "");
  const log = vi.spyOn(console, "log");
  await expect(sendSms("+972501234567", "123456")).rejects.toThrow(/TWILIO_ACCOUNT_SID/);
  expect(log).not.toHaveBeenCalled();
});
