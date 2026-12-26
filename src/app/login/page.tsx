import { redirect } from "next/navigation";
import { login } from "@/auth/service";
import { setSession } from "@/auth/session";
import { ActionForm, type FormState } from "../form";

async function enter(_: FormState, data: FormData): Promise<FormState> {
  "use server";
  const token = await login(String(data.get("email")), String(data.get("password")), String(data.get("code")));
  if (!token) return { error: "הפרטים שגויים, או שהחשבון נעול. אחרי חמישה ניסיונות שגויים החשבון ננעל ל-15 דקות." };
  await setSession(token);
  redirect("/");
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ joined?: string }> }) {
  const { joined } = await searchParams;
  return (
    <main className="narrow">
      <h1>כניסה</h1>
      {joined && <p role="status">ההצטרפות הושלמה. אפשר להיכנס עם הקוד הבא שיופיע באפליקציה.</p>}
      <div className="card">
        <ActionForm action={enter} submit="כניסה">
          <label>מייל<input name="email" type="email" autoComplete="username" className="ltr" required /></label>
          <label>סיסמה<input name="password" type="password" autoComplete="current-password" className="ltr" required /></label>
          <label>קוד מאפליקציית האימות<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" className="ltr" required /></label>
        </ActionForm>
      </div>
    </main>
  );
}
