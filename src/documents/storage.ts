import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { AwsClient } from "aws4fetch";
import { env } from "@/env";

/**
 * אחסון הקבצים. בייצור: דלי בפרוטוקול S3, ולכן מעבר לספק אחר הוא שינוי של משתני סביבה בלבד.
 * בפיתוח ובבדיקות, כשאין דלי: תיקייה מקומית.
 */

const PREFIX = "agency-ai-layer";
const TIMEOUT = 60_000;
const ATTEMPTS = 3;

/** תיקייה לכל סוכנות. השם הוא המזהה של המסמך, כי שם הקובץ עלול להכיל פרטי לקוח. */
const key = (agencyId: string, id: string) => `${PREFIX}/${agencyId}/${id}`;

function localPath(agencyId: string, id: string): string {
  // הדיסק של השרת נמחק בכל התקנה, ולכן בייצור עדיף לסרב מאשר לאבד קובץ.
  if (process.env.NODE_ENV === "production") throw new Error("FILES_BUCKET is required in production");
  return path.join(/* turbopackIgnore: true */ process.env.DOCUMENTS_DIR || ".data/documents", agencyId, id);
}

async function bucket(method: "PUT" | "GET" | "DELETE", agencyId: string, id: string, body?: Buffer, sha256?: string): Promise<Response> {
  const client = new AwsClient({
    accessKeyId: env("FILES_ACCESS_KEY_ID"), secretAccessKey: env("FILES_SECRET_ACCESS_KEY"),
    service: "s3", region: process.env.FILES_REGION || "auto",
  });
  const url = new URL(env("FILES_ENDPOINT"));
  url.hostname = `${env("FILES_BUCKET")}.${url.hostname}`;
  url.pathname = `/${key(agencyId, id)}`;
  const signal = AbortSignal.timeout(TIMEOUT);
  const content = body && new Uint8Array(body);
  for (let attempt = 1; ; attempt++) {
    const signed = await client.sign(url.toString(), {
      method, body: content,
      // האחסון דוחה קובץ שהשתבש בדרך.
      headers: sha256 ? { "x-amz-content-sha256": sha256, "content-type": "application/octet-stream" } : {},
    });
    // לא client.fetch: הוא מעביר ל-fetch אובייקט Request, ו-Next.js הופך את התוכן שלו לזרם בלי אורך. הדלי דוחה קובץ בלי אורך (411).
    const res = await fetch(signed.url, { method, headers: signed.headers, body: content, signal });
    if ((res.status < 500 && res.status !== 429) || attempt === ATTEMPTS) return res;
    await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
  }
}

const failed = (action: string, status: number) => new Error(`File storage ${action} failed with status ${status}`);

export async function putFile(agencyId: string, id: string, content: Buffer, sha256: string): Promise<void> {
  if (!process.env.FILES_BUCKET) {
    const file = localPath(agencyId, id);
    await mkdir(path.dirname(file), { recursive: true });
    return writeFile(file, content);
  }
  const res = await bucket("PUT", agencyId, id, content, sha256);
  if (!res.ok) throw failed("upload", res.status);
}

/** null כשהקובץ לא קיים. תקלה באחסון נזרקת, כדי שלא תוצג כקובץ חסר. */
export async function getFile(agencyId: string, id: string): Promise<Buffer | null> {
  if (!process.env.FILES_BUCKET) {
    return readFile(localPath(agencyId, id)).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });
  }
  const res = await bucket("GET", agencyId, id);
  if (res.status === 404) return null;
  if (!res.ok) throw failed("download", res.status);
  return Buffer.from(await res.arrayBuffer());
}

export async function removeFile(agencyId: string, id: string): Promise<void> {
  if (!process.env.FILES_BUCKET) return rm(localPath(agencyId, id), { force: true });
  const res = await bucket("DELETE", agencyId, id);
  if (!res.ok && res.status !== 404) throw failed("delete", res.status);
}
