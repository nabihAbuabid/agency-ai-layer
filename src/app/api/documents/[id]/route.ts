import { currentSession, isUuid } from "@/auth/session";
import { DocumentError, downloadDocument } from "@/documents/documents";
import { attachment } from "../../attachment";

const refuse = (status: number, message: string) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await currentSession();
  if (!session) return refuse(401, "הכניסה פגה. צריך להיכנס שוב.");
  if (!["owner", "agent", "referent"].includes(session.user.role)) return refuse(403, "אין לך הרשאה להוריד מסמכים.");
  const { id } = await params;
  if (!isUuid(id)) return refuse(404, "המסמך לא נמצא.");
  try {
    const { name, content } = await downloadDocument(session.ctx, id);
    return attachment(name, content);
  } catch (error) {
    if (error instanceof DocumentError) return refuse(error.status, error.message);
    console.error("Document download failed", error instanceof Error ? error.message : "unknown", (error as { cause?: { code?: string } }).cause?.code ?? "");
    return refuse(502, "אחסון הקבצים לא זמין כרגע. אפשר לנסות שוב.");
  }
}
