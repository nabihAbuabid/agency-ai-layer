import Link from "next/link";

export default function NotFound() {
  return <main><h1>הדף לא נמצא</h1><p>הדף לא קיים, או שאין לך הרשאה לראות אותו.</p><Link href="/">חזרה לרשימת הלקוחות</Link></main>;
}
