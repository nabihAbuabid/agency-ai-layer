import Link from "next/link";
import { redirect } from "next/navigation";
import { finishLogin, loginContact, resendLoginCode } from "@/auth/service";
import { clearChallenge, getChallenge, setSession } from "@/auth/session";
import { CODE_ERRORS, CODE_SENT } from "../../code-errors";
import { CodeInput, CodeSent } from "../../code-input";
import { ActionForm, type FormState } from "../../form";

async function verify(_: FormState, data: FormData): Promise<FormState> {
  "use server";
  const challenge = await getChallenge();
  if (!challenge) redirect("/login?expired=1");
  const done = await finishLogin(challenge, String(data.get("code")));
  if (done.result === "code") return { error: `${CODE_ERRORS.code} אחרי חמישה ניסיונות שגויים החשבון ננעל ל-15 דקות.` };
  if (done.result === "expired") return { error: "הקוד כבר לא בתוקף, או שהחשבון נעול. אפשר לבקש קוד חדש." };
  await clearChallenge();
  await setSession(done.session);
  redirect("/");
}

async function resend(): Promise<FormState> {
  "use server";
  const challenge = await getChallenge();
  const result = challenge ? await resendLoginCode(challenge) : "expired";
  if (result === "expired") redirect("/login?expired=1");
  return result === "ok" ? { notice: CODE_SENT } : { error: CODE_ERRORS[result] };
}

export default async function LoginCodePage() {
  const challenge = await getChallenge();
  const contact = challenge ? await loginContact(challenge) : null;
  if (!contact) redirect("/login");
  return (
    <main className="narrow">
      <h1>אימות הקוד</h1>
      <div className="card">
        <CodeSent to={contact} />
        <ActionForm action={verify} submit="כניסה"><CodeInput /></ActionForm>
        <hr />
        <ActionForm action={resend} submit="לא הגיע? שליחת קוד חדש" quiet />
      </div>
      <Link href="/login">חזרה לכניסה</Link>
    </main>
  );
}
