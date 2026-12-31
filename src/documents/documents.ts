import { createHash } from "node:crypto";
import { addDocument, deleteDocument, openDocument } from "@/cases/repository";
import { withUser, type UserContext } from "@/db/context";
import { allowed, extension, MAX_BYTES, MAX_MB, UPLOAD_KINDS, type UploadKind } from "./kinds";
import { getFile, putFile, removeFile } from "./storage";

/** סיבה שהעובד יכול להבין ולתקן. כל שגיאה אחרת היא תקלה. */
export class DocumentError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const startsWith = (content: Buffer, ...bytes: number[]) => content.subarray(0, bytes.length).equals(Buffer.from(bytes));
const isZip = (c: Buffer) => startsWith(c, 0x50, 0x4b, 0x03, 0x04);
const isJpeg = (c: Buffer) => startsWith(c, 0xff, 0xd8, 0xff);
/** התחלת הקובץ, ולא רק הסיומת, כדי שתוכנה ששינו לה את השם לא תיכנס. */
const LOOKS_LIKE: Record<string, (content: Buffer) => boolean> = {
  xlsx: isZip, zip: isZip, jpg: isJpeg, jpeg: isJpeg,
  xls: (c) => startsWith(c, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1),
  pdf: (c) => c.subarray(0, 1024).includes("%PDF-"),
  png: (c) => startsWith(c, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
  xml: (c) => {
    const utf16 = startsWith(c, 0xff, 0xfe) || startsWith(c, 0xfe, 0xff);
    return (utf16 ? c.subarray(2, 200).toString("latin1").replaceAll("\0", "") : c.subarray(0, 200).toString("utf8").replace(/^\uFEFF/, "")).trimStart().startsWith("<");
  },
};

export const looksRight = (ext: string, content: Buffer): boolean => LOOKS_LIKE[ext]?.(content) ?? false;

/** שם להצגה: בלי נתיב, ובלי תווים נסתרים שיכולים להסתיר את הסיומת האמיתית. */
export function cleanName(name: string): string {
  const base = name.split(/[/\\]/).pop()!.replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  const ext = extension(base);
  return base.length <= 200 ? base : `${base.slice(0, 190)}.${ext}`;
}

export type Upload = { customerId: string; kind: UploadKind; name: string; content: Buffer };

/** הרישום והקובץ נשמרים יחד: אם האחסון נכשל אין רישום, ואם הרישום נכשל הקובץ נמחק. */
export async function uploadDocument(ctx: UserContext, upload: Upload): Promise<string> {
  const { customerId, kind, content } = upload;
  const name = cleanName(upload.name);
  if (!allowed(kind, name)) throw new DocumentError(`בסוג הזה אפשר להעלות רק ${UPLOAD_KINDS[kind].map((e) => `.${e}`).join(", ")}`, 415);
  if (content.length === 0) throw new DocumentError("הקובץ ריק.", 400);
  if (content.length > MAX_BYTES) throw new DocumentError(`הקובץ גדול מ-${MAX_MB} מגה.`, 413);
  if (!LOOKS_LIKE[extension(name)](content)) throw new DocumentError("תוכן הקובץ לא מתאים לסיומת שלו. כדאי להוריד אותו שוב מהמקור.", 415);
  const agencyId = ctx.agencyId!;
  const sha256 = createHash("sha256").update(content).digest("hex");
  let stored: string | undefined;
  try {
    return await withUser(ctx, async (tx) => {
      const added = await addDocument(tx, { customerId, kind, name, sha256 });
      if (added === "no_case") throw new DocumentError("התיק לא נמצא.", 404);
      if (added === "duplicate") throw new DocumentError("הקובץ הזה כבר נמצא בתיק.", 409);
      stored = added.id;
      await putFile(agencyId, added.id, content, sha256);
      return added.id;
    });
  } catch (error) {
    if (stored) await removeFile(agencyId, stored).catch(() => console.error("Orphaned file in storage", stored));
    throw error;
  }
}

export async function downloadDocument(ctx: UserContext, id: string): Promise<{ name: string; content: Buffer }> {
  const found = await withUser(ctx, (tx) => openDocument(tx, id));
  if (!found) throw new DocumentError("המסמך לא נמצא.", 404);
  const content = await getFile(ctx.agencyId!, id);
  if (!content) throw new DocumentError("הקובץ לא נמצא באחסון.", 404);
  if (createHash("sha256").update(content).digest("hex") !== found.sha256) throw new DocumentError("הקובץ השתנה מאז שנקלט, ולכן הוא לא נפתח.", 409);
  return { name: found.file_name, content };
}

/** הקובץ נמחק לפני שהרישום נסגר: אם האחסון לא זמין, המסמך נשאר בתיק ואפשר לנסות שוב. */
export async function removeDocument(ctx: UserContext, d: { id: string; customerId: string }): Promise<void> {
  await withUser(ctx, async (tx) => {
    const result = await deleteDocument(tx, d);
    if (result === "in_use") throw new DocumentError("אי אפשר למחוק את המסמך, כי יש בתיק פוליסה שנקראה ממנו.", 409);
    if (result === "owner_only") throw new DocumentError("רק בעל הסוכנות יכול למחוק הרשאה חתומה.", 403);
    if (result === "missing") throw new DocumentError("המסמך לא נמצא. ייתכן שכבר נמחק.", 404);
    await removeFile(ctx.agencyId!, d.id);
  });
}
