import { z } from "zod";

/**
 * הרשימה הסגורה: אילו מסכים המפעיל מכיר, אילו שדות מותר לכתוב, ומה מותר לכתוב בהם.
 * מה שלא מופיע כאן לא נקרא ולא נכתב.
 */

/** שדה לא ברור מסומן כלא ברור, ולא מנוחש. */
const cell = z.object({
  state: z.enum(["value", "empty", "unclear"]),
  value: z.string().nullable(),
});
export type Cell = z.infer<typeof cell>;

const isDate = (v: string) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  return d.getUTCDate() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d <= new Date() && +m[3] >= 1900;
};

export const WRITABLE_FIELDS = {
  phone: { label: "טלפון נייד", valid: (v: string) => /^05\d-?\d{7}$/.test(v) },
  birthDate: { label: "תאריך לידה", valid: isDate },
  idIssueDate: { label: "תאריך הנפקת תעודת זהות", valid: isDate },
} as const;
export type WritableField = keyof typeof WRITABLE_FIELDS;

export const CONSENT_KINDS = {
  maslaka: "נספח א' (מסלקה)",
  policies: "נספח ב' (פוליסות)",
  har_habituach: "נספח ה' (הר הביטוח)",
} as const;
export type ConsentKind = keyof typeof CONSENT_KINDS;
const consentKind = z.enum(["maslaka", "policies", "har_habituach"]);

/** ת"ז הלקוח מופיעה בכל מסך, כי היא נבדקת בכל קריאה. */
const base = { idNumber: cell };
const fields = z.object({ phone: cell, birthDate: cell, idIssueDate: cell });

export const SCREENS = {
  case: { title: "תיק לקוח, פרטים", schema: z.object({ ...base, fullName: cell, fields }) },
  case_edit: { title: "עריכת פרטי לקוח", schema: z.object({ ...base, fields }) },
  policies: {
    title: "תיק לקוח, פוליסות",
    schema: z.object({
      ...base,
      rows: z.array(z.object({ insurer: cell, branch: cell, policyNumber: cell, premium: cell, startsOn: cell, endsOn: cell })),
      /** יש עמוד נוסף, או שורות שלא נראות במסך. */
      hasMore: z.boolean(),
    }),
  },
  consents: {
    title: "תיק לקוח, הרשאות",
    schema: z.object({ ...base, rows: z.array(z.object({ kind: consentKind, status: z.enum(["pending", "signed", "expired", "unclear"]) })) }),
  },
  signature_link: { title: "קישור לחתימה", schema: z.object({ ...base, kind: consentKind }) },
  documents: { title: "תיק לקוח, מסמכים", schema: z.object({ ...base, rows: z.array(z.object({ name: cell })) }) },
  notes: { title: "תיק לקוח, הערות", schema: z.object({ ...base, rows: z.array(z.object({ text: cell })) }) },
  note_edit: { title: "הערה חדשה", schema: z.object({ ...base, text: cell }) },
} as const;
export type ScreenId = keyof typeof SCREENS;
export type ScreenData<S extends ScreenId> = z.infer<(typeof SCREENS)[S]["schema"]>;

/** צעדי הניווט והכתיבה. commit הוא היחיד שבו מותר למידע להישלח לשורנס. */
export type Step =
  | { kind: "open_case"; idNumber: string }
  | { kind: "open_tab"; tab: "policies" | "consents" | "documents" | "notes" }
  | { kind: "next_page" }
  | { kind: "open_edit" }
  | { kind: "fill_field"; field: WritableField; value: string }
  | { kind: "open_new_note" }
  | { kind: "fill_note"; text: string }
  | { kind: "show_signature_link"; consent: ConsentKind }
  | { kind: "commit"; what: "save_field" | "save_note" | "upload_file" }
  | { kind: "commit"; what: "create_signature_link"; consent: ConsentKind };
