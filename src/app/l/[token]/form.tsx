"use client";
import { useEffect, useRef, useState } from "react";
import { consentText, ID_FILES, ID_SIDES, MAX_FAMILY, MAX_ID_BYTES, MAX_ID_MB, type IdSide, type OpenLink } from "@/leads/form";

type Step = "details" | "documents" | "family";
type Member = { id: number; relation: "spouse" | "child"; full_name: string; birth_date: string; id_number: string };
const TITLES: Record<Step, string> = { details: "הפרטים שלך", documents: "צילום תעודת זהות", family: "בני משפחה" };

const newKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll("+", "-").replaceAll("/", "_").replace("=", "");

async function send(url: string, init: RequestInit) {
  let res: Response;
  try { res = await fetch(url, init); } catch { throw new Error("אין חיבור לאינטרנט. הפרטים לא נשלחו, ואפשר לנסות שוב."); }
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? "הפרטים לא נשלחו. אפשר לנסות שוב.");
}
const json = (method: string, body: unknown) => send("/api/leads", { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });

export function LeadForm({ token, link }: { token: string; link: OpenLink }) {
  const steps: Step[] = ["details", ...(link.documents_step ? ["documents" as const] : []), ...(link.family_step ? ["family" as const] : [])];
  const [at, setAt] = useState(0);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [files, setFiles] = useState<Partial<Record<IdSide, File>>>({});
  const [family, setFamily] = useState<Member[]>([]);
  // מה כבר נשמר בשרת, כדי שניסיון חוזר אחרי תקלה ישלח רק את מה שחסר.
  const sent = useRef<{ key: string; details?: Record<string, unknown>; created: boolean }>({ key: "", created: false });
  const [uploaded, setUploaded] = useState<IdSide[]>([]);
  const top = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (at > 0 || done) top.current?.focus(); }, [at, done]);

  const [created, setCreated] = useState(false);
  const step = steps[at], last = at === steps.length - 1;

  async function create() {
    if (sent.current.created) return;
    sent.current.key ||= newKey();
    const { website, ...details } = sent.current.details!;
    await json("POST", { token, key: sent.current.key, details, website });
    sent.current.created = true;
    setCreated(true);
  }
  async function upload() {
    for (const [side, file] of Object.entries(files) as [IdSide, File | undefined][]) {
      if (!file || uploaded.includes(side)) continue;
      await send(`/api/leads/files?side=${side}`, { method: "POST", body: file, headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name), "X-Lead-Key": sent.current.key } });
      setUploaded((u) => [...u, side]);
    }
  }

  async function next(form: HTMLFormElement) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      if (step === "details") sent.current.details = { ...Object.fromEntries(new FormData(form)), consent: new FormData(form).get("consent") === "on" };
      // ליד שנפתח רק בסוף נבדק כבר עכשיו, כדי שהלקוח יתקן טעות כשהשדות עוד לפניו.
      if (step === "details" && !link.auto_lead && !last) await json("POST", { token, check: true, details: sent.current.details });
      // כמו בשורנס: כשהמתג דלוק הליד נפתח מיד אחרי הפרטים, גם אם הלקוח לא ימשיך. אחרת הכול נשלח בסוף.
      if (link.auto_lead || last) await create();
      if (sent.current.created) {
        if (step === "documents" || last) await upload();
        if (last && family.length > 0) await json("PUT", { key: sent.current.key, family: family.map((m) => ({ relation: m.relation, full_name: m.full_name, birth_date: m.birth_date, id_number: m.id_number })) });
      }
      if (last) setDone(true); else setAt(at + 1);
    } catch (e) {
      setError((e as Error).message);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } finally { setBusy(false); }
  }

  function pick(side: IdSide, input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file) return;
    const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase() ?? "";
    if (!ID_FILES.includes(ext)) { input.value = ""; return setError("אפשר לצרף תמונה (jpg, png) או קובץ pdf."); }
    if (file.size > MAX_ID_BYTES) { input.value = ""; return setError(`הקובץ גדול מ-${MAX_ID_MB} מגה.`); }
    // מאפשר לבחור שוב את אותו קובץ אחרי הסרה.
    input.value = "";
    setError(""); setFiles((f) => ({ ...f, [side]: file }));
  }
  const remove = (side: IdSide) => { setError(""); setFiles((f) => ({ ...f, [side]: undefined })); };
  const add = (relation: Member["relation"]) => setFamily((f) => [...f, { id: Math.max(0, ...f.map((m) => m.id)) + 1, relation, full_name: "", birth_date: "", id_number: "" }]);
  const edit = (id: number, over: Partial<Member>) => setFamily((f) => f.map((m) => (m.id === id ? { ...m, ...over } : m)));

  if (done) return <div className="card center"><h1 ref={top} tabIndex={-1}>תודה, הפרטים התקבלו</h1><p>{link.agency_name} תחזור אליך בהקדם. אפשר לסגור את הדף.</p></div>;
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); void next(e.currentTarget); }}>
      <p className="muted agency">{link.agency_name}</p>
      <h1 ref={top} tabIndex={-1}>{TITLES[step]}</h1>
      {steps.length > 1 && <div className="progress"><span className="muted">שלב {at + 1} מתוך {steps.length}</span>
        <div aria-hidden="true">{steps.map((s, i) => <i key={s} className={i <= at ? "on" : undefined} />)}</div></div>}
      {error && <p className="warn" role="alert">{error}</p>}

      {/* נשאר בדף גם בשלבים הבאים, כדי שחזרה אחורה לא תמחק את מה שמולא. שדות כבויים לא נבדקים ולא נשלחים. */}
      <fieldset className="plain" hidden={step !== "details"} disabled={step !== "details"}>
        <label>שם מלא<input name="full_name" required minLength={2} maxLength={100} autoComplete="name" /></label>
        <label>תעודת זהות<input name="id_number" required inputMode="numeric" maxLength={11} className="ltr" autoComplete="off" /><small>9 ספרות, כולל ספרת ביקורת</small></label>
        <div className="row two">
          <label>תאריך לידה<input name="birth_date" type="date" required min="1900-01-01" autoComplete="bday" /></label>
          <label>תאריך הנפקה<input name="id_issue_date" type="date" required min="1900-01-01" /><small>מופיע בתעודת הזהות</small></label>
        </div>
        <fieldset className="plain"><legend>מגדר</legend><div className="row two">
          {[["female", "נקבה"], ["male", "זכר"]].map(([v, t]) => <label key={v} className="tile"><input type="radio" name="gender" value={v} required /><span>{t}</span></label>)}
        </div></fieldset>
        <label>טלפון נייד<input name="phone" type="tel" required className="ltr" autoComplete="tel" placeholder="050-0000000" /></label>
        <label>מייל<input name="email" type="email" required maxLength={200} className="ltr" autoComplete="email" placeholder="name@example.com" /></label>
        {link.employer_field && <label>מקום עבודה<input name="employer" maxLength={100} autoComplete="organization" /></label>}
        {link.notes_field && <label>משהו שחשוב שנדע?<textarea name="notes" rows={3} maxLength={1000} /></label>}
        <div className="trap" aria-hidden="true"><label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label></div>
        <label className="agree"><input name="consent" type="checkbox" required /><span>{consentText(link.agency_name)}</span></label>
      </fieldset>

      {step === "documents" && <>
        <p>כדאי להוציא את התעודה מהניילון, ולצלם באור טוב כך שכל הפרטים ברורים.</p>
        {(Object.keys(ID_SIDES) as IdSide[]).map((side) => (
          <div key={side} className="photo-row">
            <label className={files[side] ? "photo has" : "photo"}>
              <input type="file" accept="image/jpeg,image/png,application/pdf" disabled={busy || uploaded.includes(side)} onChange={(e) => pick(side, e.currentTarget)} />
              <span><strong>{ID_SIDES[side]}</strong><small>{files[side] ? files[side].name : "צילום או בחירת קובץ"}</small></span>
              <b aria-hidden="true">{files[side] ? "✓" : "+"}</b>
            </label>
            {/* צילום שלא נשמר לא יעצור את הלקוח. צילום שכבר נשמר נמצא אצל הסוכנות, ולכן אין לו הסרה. */}
            {files[side] && !uploaded.includes(side) && <button type="button" className="quiet" disabled={busy} aria-label={`הסרת ${ID_SIDES[side]}`} onClick={() => remove(side)}>הסרה</button>}
          </div>
        ))}
      </>}

      {step === "family" && <>
        <p>אפשר להוסיף את בני המשפחה שרוצים לבדוק גם בשבילם.</p>
        {family.map((m) => (
          <fieldset key={m.id} className="member"><legend>{m.relation === "spouse" ? "בן או בת זוג" : "ילד או ילדה"}</legend>
            <label>שם מלא<input value={m.full_name} onChange={(e) => edit(m.id, { full_name: e.target.value })} required minLength={2} maxLength={100} autoComplete="off" /></label>
            <div className="row two">
              <label>תאריך לידה<input type="date" value={m.birth_date} onChange={(e) => edit(m.id, { birth_date: e.target.value })} required min="1900-01-01" /></label>
              <label>תעודת זהות<input value={m.id_number} onChange={(e) => edit(m.id, { id_number: e.target.value })} inputMode="numeric" maxLength={11} className="ltr" autoComplete="off" /></label>
            </div>
            <button type="button" className="quiet" onClick={() => setFamily((f) => f.filter((x) => x.id !== m.id))}>הסרה</button>
          </fieldset>
        ))}
        <div className="row add">
          {!family.some((m) => m.relation === "spouse") && <button type="button" className="quiet" onClick={() => add("spouse")}>+ בן או בת זוג</button>}
          {family.length < MAX_FAMILY && <button type="button" className="quiet" onClick={() => add("child")}>+ ילד או ילדה</button>}
        </div>
      </>}

      <button className="big" disabled={busy}>{busy ? "שולח..." : last ? "סיום ושליחה" : "המשך"}</button>
      {/* אחרי שהליד נפתח הפרטים כבר אצל הסוכנות, ולכן אי אפשר לחזור אליהם. */}
      {at > (created ? 1 : 0) && <button type="button" className="quiet back" disabled={busy} onClick={() => { setError(""); setAt(at - 1); }}>חזרה</button>}
    </form>
  );
}
