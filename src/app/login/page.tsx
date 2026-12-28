import { redirect } from "next/navigation";
import { startLogin } from "@/auth/service";
import { isSignedIn, setChallenge } from "@/auth/session";
import { CODE_ERRORS } from "../code-errors";
import { ActionForm, type FormState } from "../form";

async function enter(_: FormState, data: FormData): Promise<FormState> {
  "use server";
  const start = await startLogin(String(data.get("email")), String(data.get("phone")), String(data.get("password")));
  if (start.result === "denied") return { error: "הפרטים שגויים, או שהחשבון נעול. אחרי חמישה ניסיונות שגויים החשבון ננעל ל-15 דקות." };
  if (start.result !== "ok") return { error: CODE_ERRORS[start.result] };
  await setChallenge(start.challenge);
  redirect("/login/code");
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ joined?: string; expired?: string }> }) {
  if (await isSignedIn()) redirect("/");
  const { joined, expired } = await searchParams;
  return (
    <main className="narrow">
      <h1>כניסה</h1>
      {joined && <p role="status">ההצטרפות הושלמה, והטלפון אומת. אפשר להיכנס.</p>}
      {expired && <p className="warn" role="alert">הכניסה לא הושלמה בזמן. צריך להתחיל מחדש.</p>}
      <div className="card">
        <ActionForm action={enter} submit="שליחת קוד לטלפון">
          <label>מייל<input name="email" type="email" autoComplete="username" className="ltr" required /></label>
          <label>טלפון נייד<input name="phone" type="tel" autoComplete="tel" placeholder="050-0000000" className="ltr" required /></label>
          <label>סיסמה<input name="password" type="password" autoComplete="current-password" className="ltr" required /></label>
        </ActionForm>
      </div>
    </main>
  );
}
