/** מה שמשותף לטופס בדפדפן ולשרת. */
export const ID_SIDES = { front: "צד קדמי", back: "צד אחורי", appendix: "ספח פתוח" } as const;
export type IdSide = keyof typeof ID_SIDES;
export const isIdSide = (v: unknown): v is IdSide => typeof v === "string" && Object.hasOwn(ID_SIDES, v);
export const ID_FILES = ["jpg", "jpeg", "png", "pdf"];
export const MAX_ID_MB = 10;
export const MAX_ID_BYTES = MAX_ID_MB * 1024 * 1024;
export const MAX_FAMILY = 15;

/** נוסח זמני, עד לאישור עורך דין (ה5). כשמשנים את הנוסח מעלים את הגרסה, כדי שיהיה ידוע מה כל אחד אישר. */
export const CONSENT_VERSION = "draft-1";
export const consentText = (agency: string) => `אני מאשר/ת ל${agency} לשמור את הפרטים שמילאתי ולחזור אליי בעניינם.`;

export type OpenLink = { agency_name: string; documents_step: boolean; family_step: boolean; employer_field: boolean; notes_field: boolean; auto_lead: boolean };
