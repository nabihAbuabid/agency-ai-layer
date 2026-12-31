import { currentSession, isUuid } from "@/auth/session";
import { downloadIdFile, LEAD_ROLES, LeadError } from "@/leads/leads";
import { attachment } from "../../../attachment";

const refuse = (status: number, message: string) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await currentSession();
  if (!session) return refuse(401, "הכניסה פגה. צריך להיכנס שוב.");
  if (!(LEAD_ROLES as readonly string[]).includes(session.user.role)) return refuse(403, "אין לך הרשאה להוריד את הקובץ.");
  const { id } = await params;
  if (!isUuid(id)) return refuse(404, "הקובץ לא נמצא.");
  try {
    const { name, content } = await downloadIdFile(session.ctx, id);
    return attachment(name, content);
  } catch (error) {
    if (error instanceof LeadError) return refuse(error.status, error.message);
    console.error("Lead file download failed", error instanceof Error ? error.message : "unknown");
    return refuse(502, "אחסון הקבצים לא זמין כרגע. אפשר לנסות שוב.");
  }
}
