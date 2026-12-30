"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { label } from "@/app/labels";
import { allowed, MAX_BYTES, MAX_MB, UPLOAD_KINDS, type UploadKind } from "@/documents/kinds";

const KINDS = Object.keys(UPLOAD_KINDS) as UploadKind[];
const endings = (kind: UploadKind) => UPLOAD_KINDS[kind].map((e) => `.${e}`);

/** בחירת קובץ בלחצן או בגרירה. הבדיקות כאן חוסכות המתנה, והשרת בודק הכול שוב. */
export function UploadDocument({ customerId, documentIds }: { customerId: string; documentIds: string[] }) {
  const [kind, setKind] = useState<UploadKind>("har_habituach");
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean; id?: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();

  async function send(files: FileList | null) {
    if (busy || !files?.length) return;
    const fail = (text: string) => setMessage({ text, error: true });
    if (files.length > 1) return fail("אפשר להעלות קובץ אחד בכל פעם.");
    const file = files[0];
    if (!allowed(kind, file.name)) return fail(`במסמך מסוג "${label(kind)}" אפשר להעלות רק \u2066${endings(kind).join(", ")}\u2069`);
    if (file.size > MAX_BYTES) return fail(`הקובץ גדול מ-${MAX_MB} מגה.`);
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/documents?customer=${customerId}&kind=${kind}`, {
        method: "POST", body: file, headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) },
      });
      if (!res.ok) return fail((await res.json().catch(() => null))?.message ?? "הקובץ לא נשמר. אפשר לנסות שוב.");
      setMessage({ text: `הקובץ ${file.name} נשמר בתיק.`, error: false, id: (await res.json()).id });
      router.refresh();
    } catch {
      fail("אין חיבור לשרת. הקובץ לא נשמר, ואפשר לנסות שוב.");
    } finally {
      setBusy(false);
      // כדי שאפשר יהיה לבחור שוב את אותו קובץ אחרי תקלה.
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="upload">
      <label>סוג המסמך<select value={kind} disabled={busy} onChange={(e) => { setKind(e.target.value as UploadKind); setMessage(null); }}>
        {KINDS.map((k) => <option key={k} value={k}>{label(k)}</option>)}
      </select></label>
      <div className={over ? "drop over" : "drop"}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
        onDrop={(e) => { e.preventDefault(); setOver(false); void send(e.dataTransfer.files); }}>
        <p>{busy ? "הקובץ עולה..." : "אפשר לגרור לכאן קובץ, או"}</p>
        <button type="button" disabled={busy} onClick={() => input.current?.click()}>בחירת קובץ</button>
        <p className="muted">קבצים מסוג <span className="ltr">{endings(kind).join(", ")}</span>, עד {MAX_MB} מגה</p>
        <input ref={input} type="file" hidden aria-label="קובץ להעלאה" accept={endings(kind).join(",")} onChange={(e) => void send(e.target.files)} />
      </div>
      {/* אחרי שהמסמך נמחק, ההודעה שהוא נשמר כבר לא נכונה. */}
      {message && (!message.id || documentIds.includes(message.id)) && <p className={message.error ? "warn" : undefined} role={message.error ? "alert" : "status"}>{message.text}</p>}
    </div>
  );
}
