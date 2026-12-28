import { afterEach, expect, test, vi } from "vitest";
import { sendEmail } from "@/auth/email";
import { normalizePhone } from "@/auth/phone";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

test("מספר נייד מתקבל בכל צורת כתיבה, ומספר אחר נדחה", () => {
  for (const v of ["0501234567", "050-123-4567", "+972 50-1234567", "972501234567", "00972501234567", "+972 0501234567", "\u200f050 1234567"]) {
    expect(normalizePhone(v), v).toBe("+972501234567");
  }
  for (const v of ["", "050123456", "05012345678", "031234567", "+12025550100", "0050123456", "abc"]) expect(normalizePhone(v), v).toBeNull();
});

function resend(response: Response) {
  vi.stubEnv("RESEND_API_KEY", "re_test"); vi.stubEnv("EMAIL_FROM", "AiDo <login@example.test>");
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response);
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

test("ההודעה נשלחת ל-Resend בפורמט שלו", async () => {
  const fetch = resend(Response.json({ id: "1" }));
  await sendEmail("a@example.test", "נושא", "קוד 123456");
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe("https://api.resend.com/emails");
  expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer re_test");
  expect(JSON.parse(init!.body as string)).toEqual({ from: "AiDo <login@example.test>", to: ["a@example.test"], subject: "נושא", text: "קוד 123456" });
});

test("דחייה של Resend נזרקת עם שם השגיאה ובלי כתובת המייל", async () => {
  resend(Response.json({ name: "validation_error", message: "You can only send to a@example.test" }, { status: 403 }));
  const error = await sendEmail("a@example.test", "x", "x").catch((e: Error) => e);
  expect(String(error)).toContain("validation_error");
  expect(String(error)).not.toContain("@");
});

test("בלי הגדרות השליחה נכשלת, ולא מדפיסה את הקוד", async () => {
  vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("RESEND_API_KEY", "");
  const log = vi.spyOn(console, "log");
  await expect(sendEmail("a@example.test", "x", "123456")).rejects.toThrow(/RESEND_API_KEY/);
  expect(log).not.toHaveBeenCalled();
});
