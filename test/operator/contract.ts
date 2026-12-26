import { randomBytes } from "node:crypto";
import { expect, test } from "vitest";
import type { Surense } from "@/operator/surense";

/** לקוח הבדיקה שמולו רצות הבדיקות: שדה הטלפון שלו ריק, ותאריך הלידה מלא. */
export type Target = { surense(idNumber?: string): Surense; missingId: string };

/** אותן בדיקות בדיוק מול מסכי הדמה ומול לקוח הבדיקה בשורנס. */
export function operatorContract(target: () => Target) {
  const T = 300_000;
  test("קורא תיק מלא, כולל כל עמודי הפוליסות", async () => {
    const c = await target().surense().readCase();
    expect(c.fields.birthDate.state).toBe("value");
    expect(c.policies.length).toBeGreaterThan(0);
    expect(new Set(c.policies.map((p) => p.policyNumber.value)).size).toBe(c.policies.length);
  }, T);

  test("לא דורס פרט קיים בלי אישור", async () => {
    await expect(target().surense().updateField({ field: "birthDate", value: "01/01/1990" })).rejects.toMatchObject({ code: "EXISTING_VALUE" });
    const { fields } = await target().surense().readCase();
    expect(fields.birthDate.value).not.toBe("01/01/1990");
  }, T);

  test("ממלא פרט חסר, והרצה חוזרת לא כותבת שוב", async () => {
    expect(await target().surense().updateField({ field: "phone", value: "050-0000001" })).toBe("written");
    expect(await target().surense().updateField({ field: "phone", value: "050-0000001" })).toBe("already_there");
  }, T);

  test("מפיק קישור חתימה אחד, והרצה חוזרת מחזירה את אותו קישור", async () => {
    const first = await target().surense().signatureLink("policies");
    expect(first).toMatchObject({ outcome: "written", url: expect.stringMatching(/^https:\/\//) });
    expect(await target().surense().signatureLink("policies")).toEqual({ url: first.url, outcome: "already_there" });
  }, T);

  test("מעלה קובץ פעם אחת", async () => {
    const file = { name: `בדיקה-${randomBytes(4).toString("hex")}.txt`, mimeType: "text/plain", buffer: Buffer.from("בדיקה") };
    expect(await target().surense().uploadFile(file)).toBe("written");
    expect(await target().surense().uploadFile(file)).toBe("already_there");
  }, T);

  test("רושם הערת סטטוס פעם אחת", async () => {
    const ref = `AI-${randomBytes(4).toString("hex")}`;
    expect(await target().surense().addNote(ref, "ממצא לבדיקה")).toBe("written");
    expect(await target().surense().addNote(ref, "ממצא לבדיקה")).toBe("already_there");
  }, T);

  test("לקוח שלא קיים: נעצר", async () => {
    await expect(target().surense(target().missingId).readCase()).rejects.toMatchObject({ code: "UNKNOWN_SCREEN" });
  }, T);
}
