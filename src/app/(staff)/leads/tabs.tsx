import Link from "next/link";

export function LeadTabs({ at }: { at: "list" | "results" }) {
  return (
    <nav className="views" aria-label="לידים">
      <Link href="/leads" prefetch={false} aria-current={at === "list" ? "page" : undefined}>הרשימה</Link>
      <Link href="/leads/results" prefetch={false} aria-current={at === "results" ? "page" : undefined}>מאיפה הגיעו הלקוחות</Link>
    </nav>
  );
}
