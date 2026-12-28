import Link from "next/link";
import { redirect } from "next/navigation";
import { codeChannel } from "@/auth/code-channel";
import { showPhone } from "@/auth/phone";
import { finishJoin, MIN_PASSWORD, openInvite, resendJoinCode, startJoin } from "@/auth/service";
import { CODE_ERRORS, CODE_SENT } from "../../code-errors";
import { CodeInput, CodeSent } from "../../code-input";
import { ActionForm, type FormState } from "../../form";

const ERRORS = {
  ...CODE_ERRORS,
  expired: "הקישור כבר נוצל או שפג תוקפו. יש לבקש קישור חדש מבעל הסוכנות.",
  phone: "צריך מספר נייד ישראלי, למשל 050-0000000.",
  weak: `הסיסמה צריכה להכיל לפחות ${MIN_PASSWORD} תווים.`,
};

export default async function InvitePage({ params, searchParams }: {
  params: Promise<{ token: string }>; searchParams: Promise<{ edit?: string }>;
}) {
  const { token } = await params;
  const { edit } = await searchParams;
  const invite = await openInvite(token);
  if (!invite) return <main className="narrow"><h1>הצטרפות</h1><p className="warn">{ERRORS.expired}</p></main>;

  async function start(_: FormState, data: FormData): Promise<FormState> {
    "use server";
    if (data.get("password") !== data.get("again")) return { error: "הסיסמאות אינן זהות." };
    const result = await startJoin(token, String(data.get("phone")), String(data.get("password")));
    if (result !== "ok") return { error: ERRORS[result] };
    redirect(`/invite/${token}`);
  }

  async function finish(_: FormState, data: FormData): Promise<FormState> {
    "use server";
    const result = await finishJoin(token, String(data.get("code")));
    if (result !== "ok") return { error: ERRORS[result] };
    redirect("/login?joined=1");
  }

  async function resend(): Promise<FormState> {
    "use server";
    const result = await resendJoinCode(token);
    return result === "ok" ? { notice: CODE_SENT } : { error: ERRORS[result] };
  }

  if (invite.phone && !edit) return (
    <main className="narrow">
      <h1>אימות הקוד</h1>
      <div className="card">
        <CodeSent to={{ email: invite.email, phone: invite.phone }} />
        <p>הטלפון שנקבע לכניסה: <span className="ltr">{showPhone(invite.phone)}</span></p>
        <ActionForm key="code" action={finish} submit="סיום הצטרפות"><CodeInput /></ActionForm>
        <hr />
        <ActionForm key="resend" action={resend} submit="לא הגיע? שליחת קוד חדש" quiet />
      </div>
      <Link href={`/invite/${token}?edit=1`} prefetch={false}>המספר לא נכון? תיקון הטלפון</Link>
    </main>
  );
  return (
    <main className="narrow">
      <h1>שלום {invite.fullName}</h1>
      <div className="card">
        <p>קובעים טלפון וסיסמה, ונשלח קוד לאימות {codeChannel() === "sms" ? "לטלפון" : "למייל שמופיע כאן"}. בכל כניסה למערכת מקלידים מייל, טלפון וסיסמה, ונשלח קוד חדש.</p>
        <ActionForm key="start" action={start} submit="שליחת קוד">
          <label>מייל<input name="email" type="email" autoComplete="username" value={invite.email} className="ltr" readOnly /></label>
          <label>טלפון נייד<input name="phone" type="tel" autoComplete="tel" placeholder="050-0000000" className="ltr" required /></label>
          <label>סיסמה (לפחות {MIN_PASSWORD} תווים)<input name="password" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} className="ltr" required /></label>
          <label>הסיסמה שוב<input name="again" type="password" autoComplete="new-password" className="ltr" required /></label>
        </ActionForm>
      </div>
    </main>
  );
}
