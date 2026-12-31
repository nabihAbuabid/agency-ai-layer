"use client";
import { useState } from "react";

/** העתקה בלחיצה. כשהדפדפן חוסם העתקה, הכתובת עצמה מוצגת ואפשר לסמן אותה. */
export function CopyLink({ url, name }: { url: string; name: string }) {
  const [result, setResult] = useState("");
  return (
    <div className="copy">
      <span className="secret">{url}</span>
      <button type="button" className="quiet" aria-label={`העתקת הקישור ${name}`} onClick={async () => {
        try { await navigator.clipboard.writeText(url); setResult("הועתק"); } catch { setResult("אי אפשר להעתיק כאן. אפשר לסמן את הכתובת ולהעתיק."); }
      }}>העתקה</button>
      <span className="muted" role="status">{result}</span>
    </div>
  );
}
