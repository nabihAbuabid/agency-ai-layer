import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { audit, withWorker } from "@/db/context";
import { getFile } from "@/documents/storage";
import type { Job } from "@/queue/queue";
import { JobError, type Handler } from "@/queue/runner";
import type { ScreenAgent } from "./agent";
import type { Computer } from "./computer";
import { Surense } from "./surense";

const BRANCHES = { car: "רכב", home: "דירה", business: "עסק", personal: "פרט", pension: "פנסיוני" } as const;
const OUTCOMES = { in_progress: "בטיפול", sold: "נמכר", not_relevant: "לא רלוונטי", declined: "הלקוח סירב" } as const;
const FINDINGS = { duplicate: "כפל אפשרי", missing: "כיסוי חסר", price: "מחיר חריג" } as const;

/** סוגי המשימות של שורנס ומה מותר לבקש בכל אחד. */
export const surenseJobs = {
  "surense.read_case": z.object({}),
  "surense.update_field": z.object({
    field: z.enum(["phone", "birthDate", "idIssueDate"]), value: z.string(), approvedToReplace: z.string().optional(),
  }),
  "surense.signature_link": z.object({ consent: z.enum(["maslaka", "policies", "har_habituach"]) }),
  "surense.upload_document": z.object({ documentId: z.uuid() }),
  "surense.finding_status": z.object({
    findingId: z.uuid(), kind: z.enum(["duplicate", "missing", "price"]),
    branch: z.enum(["car", "home", "business", "personal", "pension"]),
    status: z.enum(["in_progress", "sold", "not_relevant", "declined"]),
  }),
};
export type SurenseJobKind = keyof typeof surenseJobs;

export type Station = { computer: Computer; agent: ScreenAgent };

async function perform(kind: SurenseJobKind, job: Job, surense: Surense): Promise<{ result: unknown; details: object }> {
  const input = <K extends SurenseJobKind>(k: K) => surenseJobs[k].parse(job.payload) as z.infer<(typeof surenseJobs)[K]>;
  switch (kind) {
    case "surense.read_case": {
      const result = await surense.readCase();
      return { result, details: { policies: result.policies.length } };
    }
    case "surense.update_field": {
      const write = input(kind);
      const outcome = await surense.updateField(write);
      return { result: { outcome }, details: { field: write.field, outcome } };
    }
    case "surense.signature_link": {
      const { consent } = input(kind);
      const result = await surense.signatureLink(consent);
      return { result, details: { consent, outcome: result.outcome } };
    }
    case "surense.upload_document": {
      const { documentId } = input(kind);
      const outcome = await surense.uploadFile(await loadDocument(job, documentId));
      return { result: { outcome }, details: { document_id: documentId, outcome } };
    }
    case "surense.finding_status": {
      const f = input(kind);
      const outcome = await surense.addNote(
        `AI-${f.findingId.slice(0, 8)}-${f.status}`, `ממצא: ${FINDINGS[f.kind]}, ${BRANCHES[f.branch]}. סטטוס: ${OUTCOMES[f.status]}`);
      return { result: { outcome }, details: { finding_id: f.findingId, status: f.status, outcome } };
    }
  }
}

async function loadDocument(job: Job, id: string) {
  const { rows } = await withWorker({ agencyId: job.agency_id, jobId: job.id, actor: "model" }, (tx) =>
    tx.query("select file_name, sha256 from documents where id = $1 and customer_id = $2", [id, job.customer_id]));
  if (!rows[0]) throw new JobError("NO_DOCUMENT", "המסמך לא נמצא בתיק הלקוח", true);
  const buffer = await getFile(job.agency_id, id).catch(() => { throw new JobError("STORAGE_DOWN", "אחסון הקבצים לא זמין", false); });
  if (!buffer) throw new JobError("NO_DOCUMENT", "קובץ המסמך לא נמצא באחסון", true);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  if (sha256 !== rows[0].sha256) throw new JobError("BAD_DOCUMENT", "קובץ המסמך השתנה מאז שנקלט", true);
  // חלק מהטביעה בשם הקובץ, כדי לזהות בתיק שבדיוק הקובץ הזה כבר הועלה.
  const { name, ext } = path.parse(rows[0].file_name);
  return { name: `${name}-${sha256.slice(0, 8)}${ext}`, mimeType: "application/octet-stream", buffer };
}

/** כל פעולה נרשמת ביומן כפעולה של המודל, לפני שהיא מתחילה ואחרי שהסתיימה, גם אם נעצרה. */
export function surenseHandlers(station: Station): Record<SurenseJobKind, Handler> {
  const handler = (kind: SurenseJobKind): Handler => async (job, signal) => {
    const customerId = job.customer_id;
    if (!customerId || !surenseJobs[kind].safeParse(job.payload).success) {
      throw new JobError("BAD_REQUEST", "המשימה לא תואמת לרשימת הפעולות המותרות", true);
    }
    const inAgency = <T>(fn: Parameters<typeof withWorker<T>>[1]) =>
      withWorker({ agencyId: job.agency_id, jobId: job.id, actor: "model" }, fn);
    const log = (phase: string, details: object = {}) => inAgency((tx) =>
      audit(tx, { action: kind, entity: "surense", customerId, details: { phase, ...details } }));

    const { rows } = await inAgency((tx) => tx.query("select id_number from customer_identity where customer_id = $1", [customerId]));
    await log("started");
    try {
      // ברגע הביצוע ולא רק בכניסה לתור, כי הלקוח יכול לבטל ביניהם.
      const { blocked } = (await inAgency((tx) => tx.query<{ blocked: boolean | null }>(
        "select app.job_blocked($1, $2, $3) as blocked", [kind, customerId, JSON.stringify(job.payload)]))).rows[0];
      if (blocked === null) throw new JobError("CONSENT_UNKNOWN", "עוד לא הוגדר על איזו הרשאה המשימה הזו נשענת", true);
      if (blocked) throw new JobError("CONSENT_REVOKED", "הלקוח ביטל את ההרשאה. כדי להמשיך צריך חתימה חדשה שלו", true);
      const { result, details } = await perform(kind, job, new Surense(station.computer, station.agent, rows[0]?.id_number ?? "", signal));
      await log("finished", details);
      return result;
    } catch (error) {
      await log("stopped", { code: error instanceof JobError ? error.code : "UNEXPECTED" });
      throw error;
    }
  };
  return Object.fromEntries(Object.keys(surenseJobs).map((k) => [k, handler(k as SurenseJobKind)])) as Record<SurenseJobKind, Handler>;
}
