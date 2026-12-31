/** סוג ליד ראשי, ולכל אחד הסוגים המשניים שלו. החלוקה של חגית: רשימה אחת ארוכה, כמו בשורנס, פחות נוחה. */
export const LEAD_TYPES: Record<string, { example: string; question?: string; subtypes: readonly string[] }> = {
  "ביטוח אלמנטרי": { example: "רכב, דירה, עסק", question: "איזה ביטוח אלמנטרי?", subtypes: ["רכב", "דירה", "עסק"] },
  "ביטוח פרט": { example: "בריאות, חיים", question: "איזה ביטוח פרט?", subtypes: ["בריאות", "חיים", "אכ\"ע"] },
  "פיננסים": { example: "פנסיה, גמל", question: "איזה תחום בפיננסים?", subtypes: ["פנסיה", "גמל", "גמל להשקעה", "השתלמות", "השקעות", "אכ\"ע"] },
  "תכנון פרישה": { example: "לקראת היציאה לפנסיה", subtypes: [] },
  "בדיקת תיק": { example: "פיננסים ופרט", subtypes: [] },
};
export const isLeadType = (type: string | null, subtype: string | null): boolean =>
  type === null ? subtype === null : Object.hasOwn(LEAD_TYPES, type) && (subtype === null || LEAD_TYPES[type].subtypes.includes(subtype));
