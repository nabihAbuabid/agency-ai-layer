"use client";
import { useState } from "react";
import type { LinkRow, StaffOption } from "@/links/links";

type Props = {
  agency: string; link: Partial<LinkRow>; sources: string[]; leadTypes: string[];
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

/** אותם שדות כמו בטופס "יצירת קישור חדש" בשורנס, כדי שסוכן שעובר אלינו יכיר אותו. */
export function LinkFields({ agency, link, sources, leadTypes, staff }: Props) {
  const [maslaka, setMaslaka] = useState(link.proxy_maslaka ?? true);
  const [har, setHar] = useState(link.proxy_har_habituach ?? true);
  const [policies, setPolicies] = useState(link.proxy_policies ?? true);
  const [lead, setLead] = useState(link.auto_lead ?? true);
  return (
    <>
      <Switch name="active" title="קישור פעיל" on={link.active} />
      <label>סוכנות<input value={agency} readOnly /></label>
      <label>שם הקישור *<input name="name" defaultValue={link.name} required minLength={2} maxLength={80} placeholder="למשל: הרצאה בחיפה" /></label>
      <Person name="manager_id" title={'מת"ל *'} hint="הסוכן שיוגדר ללקוחות החדשים שיגיעו מהקישור" options={staff.managers} value={link.manager_id} empty="בחירה" required />
      <label>מקור *
        <input name="source" list="link-sources" defaultValue={link.source} required minLength={2} maxLength={60} placeholder="בחירה מהרשימה, או כתיבת מקור חדש" autoComplete="off" />
        <small>המקור שיירשם ללקוחות וללידים שיגיעו מהקישור</small>
      </label>
      <datalist id="link-sources">{sources.map((s) => <option key={s} value={s} />)}</datalist>

      <h2>ייפויי כוח כלולים</h2>
      <Switch name="proxy_maslaka" title="מסלקה (נספח א')" on={link.proxy_maslaka} onChange={setMaslaka} />
      {maslaka && <label>חשבון מסלקה *<input name="maslaka_account" defaultValue={link.maslaka_account ?? agency} required minLength={2} maxLength={80} /></label>}
      <Switch name="proxy_har_habituach" title="הר הביטוח (נספח ה')" on={link.proxy_har_habituach} onChange={setHar} />
      <Switch name="proxy_policies" title="פוליסות (נספח ב')" on={link.proxy_policies} onChange={setPolicies} />
      {(har || policies) && <Person name="license_holder_id" title="בעל רישיון *" hint="מופיע במסמכי ייפוי הכוח (נספח ה' וב' בלבד)" options={staff.licensed} value={link.license_holder_id} empty="בחירה" required />}

      <h2>מה הלקוח יתבקש למלא</h2>
      <Switch name="documents_step" title="שלב העלאת מסמכים מזהים" hint="הלקוח יתבקש לצלם או להעלות תעודת זהות, ויוכל לדלג" on={link.documents_step} />
      <Switch name="family_step" title="שלב בני משפחה" hint="הלקוח יתבקש להוסיף בן או בת זוג וילדים, ויוכל לדלג" on={link.family_step} />
      <Switch name="employer_field" title="שדה מעסיק" hint="יוצג עם הפרטים האישיים ויישמר בליד" on={link.employer_field} />
      <Switch name="notes_field" title="שדה הערות" hint="יוצג עם הפרטים האישיים ויישמר בליד" on={link.notes_field} />

      <h2>ליד</h2>
      <Switch name="auto_lead" title="הקמת ליד באופן אוטומטי" hint="ליד חדש ייפתח מיד אחרי מילוי הפרטים הראשונים" on={link.auto_lead} onChange={setLead} />
      {lead && <>
        <label>סוג ליד<input name="lead_type" list="link-lead-types" defaultValue={link.lead_type ?? ""} maxLength={60} autoComplete="off" /></label>
        <datalist id="link-lead-types">{leadTypes.map((s) => <option key={s} value={s} />)}</datalist>
        <Person name="handler_id" title="גורם מטפל" options={staff.handlers} value={link.handler_id} empty="לא נבחר" />
      </>}
    </>
  );
}
