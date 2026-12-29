"use client";
import { startTransition, useActionState, useEffect, useRef } from "react";

export type FormState = { error?: string; link?: string; notice?: string };

const START: FormState = {};

/** טופס שמציג את השגיאה או את הקישור שהפעולה החזירה. עם כמה כפתורים, הערך של הכפתור שנלחץ נשלח בשדה choice. */
export function ActionForm({ action, submit, children, className, quiet }: {
  action: (state: FormState, data: FormData) => Promise<FormState>; submit: string | { value: string; text: string; quiet?: boolean }[]; children?: React.ReactNode; className?: string; quiet?: boolean;
}) {
  const [state, run, pending] = useActionState(action, START);
  const form = useRef<HTMLFormElement>(null);
  // React מרוקן את הטופס אחרי כל שליחה. כאן מרוקנים רק בהצלחה, כדי שטעות בשדה אחד לא תמחק את האחרים.
  // ולא בטעינה, כי הדפדפן כבר מילא פרטים שמורים.
  useEffect(() => { if (state !== START && !state.error) form.current?.reset(); }, [state]);
  return (
    <form ref={form} action={run} className={className} onSubmit={(e) => {
      e.preventDefault();
      const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
      startTransition(() => run(data));
    }}>
      {state.error && <p className="warn" role="alert">{state.error}</p>}
      {state.notice && <p role="status">{state.notice}</p>}
      {children}
      {typeof submit === "string" ? <button disabled={pending} className={quiet ? "quiet" : undefined}>{submit}</button> : (
        <div className="row">{submit.map((b) => (
          <button key={b.value} name="choice" value={b.value} disabled={pending} className={b.quiet ? "quiet" : undefined}>{b.text}</button>
        ))}</div>
      )}
      {state.link && (
        <p role="status">קישור הצטרפות חד-פעמי, בתוקף ל-72 שעות. הוא מוצג רק עכשיו ולא נשלח לבד, ולכן צריך להעתיק ולשלוח אותו לעובד:<br /><span className="secret">{state.link}</span></p>
      )}
    </form>
  );
}
