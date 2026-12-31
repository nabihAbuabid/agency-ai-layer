import type { Metadata } from "next";
import { leadsAreLive, openLink } from "@/leads/leads";
import { LeadForm } from "./form";

export const metadata: Metadata = { title: "השארת פרטים", robots: { index: false, follow: false } };

/** פתוח לכולם בלי כניסה, כמו דף הביטול של הלקוח (/u), הכניסה וההצטרפות. */
export default async function PublicLeadPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = await openLink(token);
  if (!link) return <main className="lead"><div className="card"><h1>הקישור לא פעיל</h1><p>ייתכן שהכתובת לא הועתקה במלואה, או שהקישור נסגר. כדאי לפנות לסוכן ששלח אותו.</p></div></main>;
  return (
    <main className="lead">
      {!leadsAreLive() && <p className="warn">גרסת ניסיון: יש למלא פרטים מומצאים בלבד.</p>}
      <LeadForm token={token} link={link} />
    </main>
  );
}
