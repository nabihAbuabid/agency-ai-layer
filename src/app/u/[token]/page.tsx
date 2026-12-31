import type { Metadata } from "next";
import { revalidatePath } from "next/cache";
import { openOptOut, stopByCustomer } from "@/cases/opt-out";
import { ActionForm, type FormState } from "../../form";

export const metadata: Metadata = { title: "הפסקת הודעות והרשאות", robots: { index: false, follow: false } };

const CLOSED = "הקישור לא פעיל. כדאי לפנות לסוכנות.";

async function stop(token: string, _: FormState, data: FormData): Promise<FormState> {
  "use server";
  const what = { messages: data.get("messages") === "on", permissions: data.get("permissions") === "on" };
  if (!what.messages && !what.permissions) return { error: "צריך לסמן מה להפסיק, ואז ללחוץ על אישור." };
  if (!await stopByCustomer(token, what)) return { error: CLOSED };
  revalidatePath(`/u/${token}`);
  return {};
}

function Choice({ name, title, children }: { name: string; title: string; children: string }) {
  return <label className="choice"><input type="checkbox" name={name} /><span><strong>{title}</strong><small>{children}</small></span></label>;
}

/** פתיחת הדף לא מבטלת כלום, כי אפליקציות הודעות פותחות קישורים לבד כדי להציג תצוגה מקדימה. */
export default async function OptOutPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const state = await openOptOut(token);
  if (!state) return <main className="lead"><div className="card"><h1>הקישור לא פעיל</h1><p>ייתכן שהכתובת לא הועתקה במלואה. כדאי לפנות לסוכן ששלח אותה.</p></div></main>;
  const { messages_stopped: messages, permissions_stopped: permissions } = state;
  const some = messages || permissions;
  return (
    <main className="lead optout">
      <div className="card">
        <p className="muted agency">{state.agency_name}</p>
        {some ? (
          <div className="center" role="status">
            <span className="check" aria-hidden="true">✓</span>
            <h1>הבקשה נרשמה</h1>
            {messages && <p>המערכת לא תשלח לך עוד הודעות.</p>}
            {permissions && <p>המערכת לא תביא עוד מידע על הביטוחים שלך. כדי לחזור לזה צריך לחתום שוב, דרך הסוכנות.</p>}
          </div>
        ) : <><h1>מה להפסיק?</h1><p className="muted">אפשר לבחור אחד, או את שניהם.</p></>}
        {!(messages && permissions) && <>
          {some && <h2>עוד משהו להפסיק?</h2>}
          {/* המפתח מנקה הודעת שגיאה ישנה כשהמצב משתנה. */}
          <ActionForm key={`${messages}${permissions}`} action={stop.bind(null, token)} submit="אישור" quiet={some}>
            {!messages && <Choice name="messages" title="לא לשלוח לי הודעות">גם לא תזכורות. הסוכן עדיין יכול להתקשר.</Choice>}
            {!permissions && <Choice name="permissions" title="לבטל את ההרשאות שנתתי">לא נביא עוד מידע על הביטוחים שלך.</Choice>}
          </ActionForm>
        </>}
      </div>
    </main>
  );
}
