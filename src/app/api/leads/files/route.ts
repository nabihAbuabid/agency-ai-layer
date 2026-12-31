import { isIdSide, MAX_ID_BYTES, MAX_ID_MB } from "@/leads/form";
import { addIdFile, LeadError } from "@/leads/leads";
import { readBody } from "../../read-body";

const refuse = (status: number, message: string) => Response.json({ message }, { status });

/** צילום ת"ז מהטופס הציבורי. המפתח והשם עוברים בכותרות ולא בכתובת, כדי שלא יישמרו ביומני השרת. */
export async function POST(request: Request) {
  const header = request.headers.get("x-file-name"), side = new URL(request.url).searchParams.get("side");
  if (!header || !isIdSide(side) || request.headers.get("content-type") !== "application/octet-stream") return refuse(415, "הבקשה לא תקינה.");
  let name: string;
  try { name = decodeURIComponent(header); } catch { return refuse(400, "שם הקובץ לא תקין."); }
  try {
    const content = await readBody(request, MAX_ID_BYTES);
    if (!content) return refuse(413, `הקובץ גדול מ-${MAX_ID_MB} מגה.`);
    await addIdFile(request.headers.get("x-lead-key"), side, name, content);
    return Response.json({ ok: true }, { status: 201 });
  } catch (error) {
    if (error instanceof LeadError) return refuse(error.status, error.message);
    console.error("Lead file failed", (error as { code?: string }).code ?? (error instanceof Error ? error.message : "unknown"));
    return refuse(502, "הצילום לא נשמר בגלל תקלה. אפשר לנסות שוב.");
  }
}
