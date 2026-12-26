"use client";
import { useActionState } from "react";

export type FormState = { error?: string; link?: string };

/** טופס שמציג את השגיאה או את הקישור שהפעולה החזירה. */
export function ActionForm({ action, submit, children, className }: {
  action: (state: FormState, data: FormData) => Promise<FormState>; submit: string; children?: React.ReactNode; className?: string;
}) {
  const [state, run, pending] = useActionState(action, {});
  return (
    <form action={run} className={className}>
      {state.error && <p className="warn" role="alert">{state.error}</p>}
      {children}
      <button disabled={pending}>{submit}</button>
      {state.link && (
        <p role="status">קישור הצטרפות חד-פעמי, בתוקף ל-72 שעות. הוא מוצג רק עכשיו:<br /><span className="secret">{state.link}</span></p>
      )}
    </form>
  );
}
