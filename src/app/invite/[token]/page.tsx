import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { acceptInvite, MIN_PASSWORD, openInvite } from "@/auth/service";
import { ActionForm, type FormState } from "../../form";

const ERRORS = {
  expired: "הקישור כבר נוצל או שפג תוקפו. יש לבקש קישור חדש מבעל הסוכנות.",
  weak: `הסיסמה צריכה להכיל לפחות ${MIN_PASSWORD} תווים.`,
  code: "הקוד שגוי. יש להקליד את הקוד שמופיע עכשיו באפליקציה.",
};

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invite = await openInvite(token);
  if (!invite) return <main className="narrow"><h1>הצטרפות</h1><p className="warn">{ERRORS.expired}</p></main>;

  async function join(_: FormState, data: FormData): Promise<FormState> {
    "use server";
    if (data.get("password") !== data.get("again")) return { error: "הסיסמאות אינן זהות." };
    const result = await acceptInvite(token, String(data.get("password")), String(data.get("code")));
    if (result !== "ok") return { error: ERRORS[result] };
    redirect("/login?joined=1");
  }

  const qr = await QRCode.toDataURL(invite.uri, { width: 220, margin: 1 });
  return (
    <main className="narrow">
      <h1>שלום {invite.fullName}</h1>
      <div className="card">
        <p>1. סורקים את הקוד באפליקציית אימות, כמו Google Authenticator.</p>
        {/* eslint-disable-next-line @next/next/no-img-element -- תמונה שנוצרה כאן, בלי בקשת רשת */}
        <img src={qr} alt="קוד לסריקה באפליקציית האימות" width={220} height={220} />
        <p className="muted">אי אפשר לסרוק? מקלידים את המפתח:<br /><span className="secret">{invite.secret}</span></p>
        <p>2. בוחרים סיסמה ומקלידים את הקוד שמופיע באפליקציה.</p>
        <ActionForm action={join} submit="סיום הצטרפות">
          <input type="hidden" name="username" autoComplete="username" value={invite.email} readOnly />
          <label>סיסמה (לפחות {MIN_PASSWORD} תווים)<input name="password" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} className="ltr" required /></label>
          <label>הסיסמה שוב<input name="again" type="password" autoComplete="new-password" className="ltr" required /></label>
          <label>קוד מהאפליקציה<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" className="ltr" required /></label>
        </ActionForm>
      </div>
    </main>
  );
}
