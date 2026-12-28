import { afterEach, expect, test, vi } from "vitest";
import { maskPhone, normalizePhone, showPhone } from "@/auth/phone";
import { sendSms } from "@/auth/sms";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

test("מספר נייד מתקבל בכל צורת כתיבה, ומספר אחר נדחה", () => {
  for (const v of ["0501234567", "050-123-4567", "+972 50-1234567", "972501234567", "00972501234567", "+972 0501234567", "\u200f050 1234567"]) {
    expect(normalizePhone(v), v).toBe("+972501234567");
  }
  for (const v of ["", "050123456", "05012345678", "031234567", "+12025550100", "0050123456", "abc"]) expect(normalizePhone(v), v).toBeNull();
  expect(maskPhone("+972501234567")).not.toContain("123");
  expect(showPhone("+972501234567")).toBe("050-1234567");
});

function textme(response: Response) {
  vi.stubEnv("TEXTME_API_TOKEN", "secret"); vi.stubEnv("TEXTME_USERNAME", "agency"); vi.stubEnv("TEXTME_SOURCE", "AiDo");
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response);
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

test("ההודעה נשלחת ל-TextMe בפורמט שלו", async () => {
  for (const status of [0, "0"]) {
    const fetch = textme(Response.json({ status, message: "SMS will be sent", shipment_id: "x" }));
    await sendSms("+972501234567", "קוד 123456");
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://my.textme.co.il/api");
    expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer secret");
    expect(JSON.parse(init!.body as string)).toEqual({
      sms: { user: { username: "agency" }, source: "AiDo", destinations: { phone: "501234567" }, message: "קוד 123456" },
    });
  }
});

test("דחייה של TextMe נזרקת גם כשהיא מגיעה כ-HTTP 200, עם מספר השגיאה ובלי הטלפון", async () => {
  textme(Response.json({ status: 515, message: "source for 0501234567 is not verified" }));
  const error = await sendSms("+972501234567", "x").catch((e: Error) => e);
  expect(String(error)).toContain("515");
  expect(String(error)).not.toContain("501234567");
  textme(new Response("<html>", { status: 200 }));
  await expect(sendSms("+972501234567", "x")).rejects.toThrow(/unknown/);
  textme(Response.json({ status: 0 }, { status: 502 }));
  await expect(sendSms("+972501234567", "x")).rejects.toThrow(/502/);
});

test("בלי הגדרות של TextMe השליחה נכשלת, ולא מדפיסה את הקוד", async () => {
  vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("TEXTME_API_TOKEN", "");
  const log = vi.spyOn(console, "log");
  await expect(sendSms("+972501234567", "123456")).rejects.toThrow(/TEXTME_API_TOKEN/);
  expect(log).not.toHaveBeenCalled();
});
