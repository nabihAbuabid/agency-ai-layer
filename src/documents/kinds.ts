/** מה מותר להעלות בכל סוג מסמך. משמש גם את הטופס בדפדפן וגם את הבדיקה בשרת. */
export const UPLOAD_KINDS = {
  har_habituach: ["xlsx", "xls"],
  maslaka: ["xml", "zip"],
  policy: ["pdf"],
  signed_consent: ["pdf", "jpg", "jpeg", "png"],
  id_card: ["jpg", "jpeg", "png", "pdf"],
} as const;
export type UploadKind = keyof typeof UPLOAD_KINDS;
export const isUploadKind = (v: unknown): v is UploadKind => typeof v === "string" && Object.hasOwn(UPLOAD_KINDS, v);

export const MAX_MB = 20;
export const MAX_BYTES = MAX_MB * 1024 * 1024;

export const extension = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "";
export const allowed = (kind: UploadKind, name: string) => (UPLOAD_KINDS[kind] as readonly string[]).includes(extension(name));
