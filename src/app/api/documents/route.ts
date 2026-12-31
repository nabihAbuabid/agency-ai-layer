import { currentSession, isUuid } from "@/auth/session";
import { DocumentError, uploadDocument } from "@/documents/documents";
import { isUploadKind, MAX_BYTES, MAX_MB } from "@/documents/kinds";
import { readBody } from "../read-body";

const refuse = (status: number, message: string) => Response.json({ message }, { status });
const TOO_BIG = `הקובץ גדול מ-${MAX_MB} מגה.`;

/** הקובץ הוא גוף הבקשה. השם עובר בכותרת ולא בכתובת, כדי שלא יישמר ביומני השרת. */
export async function POST(request: Request) {
  // דורש כותרת שטופס מאתר אחר לא יכול לשלוח.
  const header = request.headers.get("x-file-name");
  if (!header || request.headers.get("content-type") !== "application/octet-stream") return refuse(415, "הבקשה לא תקינה.");
  const session = await currentSession();
  if (!session) return refuse(401, "הכניסה פגה. צריך להיכנס שוב.");
  if (!["owner", "agent", "referent"].includes(session.user.role)) return refuse(403, "אין לך הרשאה להעלות מסמכים.");
  const query = new URL(request.url).searchParams;
  const customerId = query.get("customer") ?? "", kind = query.get("kind");
  if (!isUuid(customerId) || !isUploadKind(kind)) return refuse(400, "צריך לבחור תיק וסוג מסמך.");
  let name: string;
  try { name = decodeURIComponent(header); } catch { return refuse(400, "שם הקובץ לא תקין."); }
  try {
    const content = await readBody(request, MAX_BYTES);
    if (!content) return refuse(413, TOO_BIG);
    return Response.json({ id: await uploadDocument(session.ctx, { customerId, kind, name, content }) }, { status: 201 });
  } catch (error) {
    if (error instanceof DocumentError) return refuse(error.status, error.message);
    console.error("Document upload failed", error instanceof Error ? error.message : "unknown", (error as { cause?: { code?: string } }).cause?.code ?? "");
    return refuse(502, "הקובץ לא נשמר בגלל תקלה. אפשר לנסות שוב.");
  }
}
