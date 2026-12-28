/** נייד ישראלי בפורמט ‎+9725XXXXXXXX, או null. */
export function normalizePhone(input: string): string | null {
  const digits = input.replace(/[\s\-().\u200e\u200f\u202a-\u202e]/g, "").replace(/^(\+|00)?972(?=0?5)/, "0").replace(/^00?5/, "05");
  return /^05\d{8}$/.test(digits) ? `+972${digits.slice(1)}` : null;
}

/** ‎+972501234567 מוצג כ-050-1234567. */
export const showPhone = (phone: string) => `0${phone.slice(4, 6)}-${phone.slice(6)}`;
