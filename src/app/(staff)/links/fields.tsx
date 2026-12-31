"use client";
import { useState } from "react";
import { LEAD_TYPES } from "@/links/lead-types";
import type { LinkRow, StaffOption } from "@/links/links";

type Props = {
  agency: string; link: Partial<LinkRow>; sources: string[];
  staff: { managers: StaffOption[]; licensed: StaffOption[]; handlers: StaffOption[] };
};

function Switch({ name, title, hint, on, onChange }: { name: string; title: string; hint?: string; on?: boolean; onChange?: (on: boolean) => void }) {
  return (
    <label className="switch">
      <span>{title}{hint && <small>{hint}</small>}</span>
      <input type="checkbox" role="switch" name={name} defaultChecked={on ?? true} onChange={(e) => onChange?.(e.target.checked)} />
    </label>
  );
}

function Person({ name, title, hint, options, value, empty, required }: { name: string; title: string; hint?: string; options: StaffOption[]; value?: string | null; empty: string; required?: boolean }) {
  return (
    <label>{title}
      <select name={name} defaultValue={value ?? ""} required={required}>
        <option value="">{empty}</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.full_name}</option>)}
      </select>
      {hint && <small>{hint}</small>}
    </label>
  );
}

const ICONS: Record<string, string> = {
  "הרצאה": "M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0z M5 11a7 7 0 0 0 14 0 M12 18v3 M9 21h6",
  "אינסטגרם": "M4 8h3l2-3h6l2 3h3v11H4z M12 10a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7",
  "פייסבוק": "M9 5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7 M3 20c0-4 2.5-6 6-6s6 2 6 6 M16 5.5a3.2 3.2 0 0 1 0 6 M18 14.5c2 .8 3 2.6 3 5.5",
  "וואטסאפ": "M4 20l1.5-4A8 8 0 1 1 9 19z M9 11h6 M9 14h4",
  "אתר": "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18 M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18",
  "חבר מביא חבר": "M12 20s-8-5-8-10.5A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8 2.500C20 15 12 20 12 20z",
  "ביטוח אלמנטרי": "M4 16v-4l2-5h12l2 5v4z M4 12h16 M6 16v3 M18 16v3",
  "ביטוח פרט": "M12 3l8 3v6c0 5-3.500 8-8 9c-4.500-1-8-4-8-9V6z M12 9v6 M9 12h6",
  "פיננסים": "M4 20h16 M6 20v-6 M11 20V9 M16 20V5",
  "תכנון פרישה": "M5 6h14v14H5z M5 10h14 M9 3.500v4 M15 3.500v4 M9 15l2 2l4-4",
  "בדיקת תיק": "M10 4a6 6 0 1 0 0 12a6 6 0 1 0 0-12 M15 15l5 5",
};
const PLACE = "M12 21s-7-6-7-11a7 7 0 0 1 14 0c0 5-7 11-7 11z M12 7.500a2.500 2.500 0 1 0 0 5a2.500 2.500 0 1 0 0-5";
const PLUS = "M12 5v14 M5 12h14";

function Tile({ name, value, text, small, icon, checked, required, onPick }: { name: string; value: string; text: string; small?: string; icon?: string; checked: boolean; required?: boolean; onPick: () => void }) {
  return (
    <label className="tile"><input type="radio" name={name} value={value} checked={checked} required={required} onChange={onPick} />
      <span>{icon && <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon} /></svg>}{text}{small && <small>{small}</small>}</span>
    </label>
  );
}

const OTHER = "*";
const join = (source: string, topic: string) => [source.trim(), topic].filter(Boolean).join(" - ").slice(0, 80);

/**
 * אותם פרטים כמו בטופס "יצירת קישור חדש" בשורנס, אבל במסך נוח יותר, לבקשת חגית:
 * שלוש שאלות לפי הסדר, והשאר מלא מראש תחת "הגדרות נוספות".
 */
export function LinkFields({ agency, link, sources, staff }: Props) {
  const [source, setSource] = useState(link.source ?? "");
  const [other, setOther] = useState(false);
  const [type, setType] = useState(link.lead_type ?? "");
  const [subtype, setSubtype] = useState(link.lead_subtype ?? "");
  // השם נכתב לבד לפי התשובות, עד שהסוכן כותב שם משלו. בעריכה השם הקיים נשאר.
  const [ownName, setOwnName] = useState(link.name ?? "");
  const [open, setOpen] = useState(false);
  const [maslaka, setMaslaka] = useState(link.proxy_maslaka ?? true);
  const [har, setHar] = useState(link.proxy_har_habituach ?? true);
  const [policies, setPolicies] = useState(link.proxy_policies ?? true);
  const [lead, setLead] = useState(link.auto_lead ?? true);
  const lead_type = LEAD_TYPES[type];
  return (
    <>
      <fieldset className="step"><legend><b>1</b>איפה מפרסמים את הקישור?</legend>
        <div className="tiles">
          {sources.map((s) => <Tile key={s} name="place" value={s} text={s} icon={ICONS[s] ?? PLACE} checked={!other && s === source} required onPick={() => { setOther(false); setSource(s); }} />)}
          <Tile name="place" value={OTHER} text="מקום אחר" icon={PLUS} checked={other} required onPick={() => { setOther(true); setSource(""); }} />
        </div>
        {other ? <label className="extra">איזה מקום?<input name="source" value={source} onChange={(e) => setSource(e.target.value)} required minLength={2} maxLength={60} autoComplete="off" autoFocus /></label>
          : <input type="hidden" name="source" value={source} />}
      </fieldset>

      <fieldset className="step"><legend><b>2</b>על מה הפרסום?</legend>
        <div className="tiles">
          {Object.entries(LEAD_TYPES).map(([t, { example }]) => <Tile key={t} name="lead_type" value={t} text={t} small={example} icon={ICONS[t]} checked={t === type} onPick={() => { setType(t); setSubtype(""); }} />)}
        </div>
        {lead_type?.question && <fieldset className="extra"><legend>{lead_type.question}</legend>
          <div className="tiles">{["", ...lead_type.subtypes].map((t) => <Tile key={t} name="lead_subtype" value={t} text={t || "כל הסוגים"} checked={t === subtype} onPick={() => setSubtype(t)} />)}</div>
        </fieldset>}
      </fieldset>

      <div className="step"><label><span className="legend"><b>3</b>איך לקרוא לקישור?</span>
        <input name="name" value={ownName || join(source, subtype || type)} onChange={(e) => setOwnName(e.target.value)} required minLength={2} maxLength={80} placeholder="השם ייכתב לבד לפי התשובות" autoComplete="off" />
        <small>רק הסוכנות רואה את השם. אפשר לשנות אותו, למשל להוסיף עיר או תאריך.</small></label>
      </div>

      {/* שדה חסר בתוך חלק סגור היה עוצר את השליחה בלי הסבר, ולכן הוא נפתח לבד. */}
      <details className="more" open={open} onToggle={(e) => setOpen(e.currentTarget.open)} onInvalidCapture={() => setOpen(true)}>
        <summary>הגדרות נוספות<small>הכול כבר מלא. פותחים רק כדי לשנות.</small></summary>
        <div className="groups">
          <section><h2>שיוך</h2>
            <label>סוכנות<input value={agency} readOnly /></label>
            <Person name="manager_id" title={'מת"ל *'} hint="הסוכן שיוגדר ללקוחות שיגיעו מהקישור" options={staff.managers} value={link.manager_id} empty="בחירה" required />
            {lead && <Person name="handler_id" title="גורם מטפל בליד" options={staff.handlers} value={link.handler_id} empty="לא נבחר" />}
            <Switch name="auto_lead" title="הקמת ליד באופן אוטומטי" hint="מיד אחרי מילוי הפרטים הראשונים" on={link.auto_lead} onChange={setLead} />
            <Switch name="active" title="קישור פעיל" on={link.active} />
          </section>
          <section><h2>ייפויי כוח כלולים<small>הבחירה נשמרת. החתימה עצמה עוד נעשית בשורנס.</small></h2>
            <Switch name="proxy_maslaka" title="מסלקה (נספח א')" on={link.proxy_maslaka} onChange={setMaslaka} />
            {maslaka && <label>חשבון מסלקה *<input name="maslaka_account" defaultValue={link.maslaka_account ?? agency} required minLength={2} maxLength={80} /></label>}
            <Switch name="proxy_har_habituach" title="הר הביטוח (נספח ה')" on={link.proxy_har_habituach} onChange={setHar} />
            <Switch name="proxy_policies" title="פוליסות (נספח ב')" on={link.proxy_policies} onChange={setPolicies} />
            {(har || policies) && <Person name="license_holder_id" title="בעל רישיון *" hint="מופיע בנספח ה' וב' בלבד" options={staff.licensed} value={link.license_holder_id} empty="בחירה" required />}
          </section>
          <section><h2>מה הלקוח ימלא</h2>
            <Switch name="documents_step" title="העלאת מסמכים מזהים" hint="הלקוח יוכל לדלג" on={link.documents_step} />
            <Switch name="family_step" title="בני משפחה" hint="בן או בת זוג וילדים. הלקוח יוכל לדלג" on={link.family_step} />
            <Switch name="employer_field" title="שדה מעסיק" on={link.employer_field} />
            <Switch name="notes_field" title="שדה הערות" on={link.notes_field} />
          </section>
        </div>
      </details>
    </>
  );
}
