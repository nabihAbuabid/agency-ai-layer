"use client";

/** בלי הקובץ הזה תקלה בשרת מציגה דף באנגלית. הפרטים נרשמים בשרת ולא מוצגים כאן. */
export default function ErrorPage({ retry }: { retry: () => void }) {
  return <main><h1>משהו השתבש</h1><p>הפעולה לא הושלמה. אפשר לנסות שוב, ואם זה חוזר לפנות למנהל המערכת.</p><button onClick={() => retry()}>לנסות שוב</button></main>;
}
