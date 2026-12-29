import Link from "next/link";
import { Fragment } from "react";

const TOKEN = /\*\*(.+?)\*\*|\[([^\][]+)\]\((\/customers\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\)/g;

function inline(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    out.push(text.slice(at, m.index));
    out.push(m[3] ? <Link href={m[3]} prefetch={false}>{m[2]}</Link> : <strong>{inline(m[1])}</strong>);
    at = m.index + m[0].length;
  }
  return [...out, text.slice(at)].map((node, i) => <Fragment key={i}>{node}</Fragment>);
}

/** מציג תשובה של המודל: פסקאות, רשימות, הדגשה וקישור לתיק. כל השאר, כולל קישור חיצוני ותמונה, נשאר טקסט רגיל. */
export function Answer({ text }: { text: string }) {
  const blocks: { list: boolean; lines: string[] }[] = [];
  for (const line of text.split("\n")) {
    const list = /^\s*[-*•]\s+/.test(line);
    const open = blocks.at(-1);
    if (!line.trim()) blocks.push({ list: false, lines: [] });
    else if (open && open.lines.length && open.list === list) open.lines.push(line);
    else blocks.push({ list, lines: [line] });
  }
  return blocks.filter((b) => b.lines.length).map((b, i) => b.list
    ? <ul key={i}>{b.lines.map((l, j) => <li key={j}>{inline(l.replace(/^\s*[-*•]\s+/, ""))}</li>)}</ul>
    : <p key={i}>{b.lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{inline(l)}</Fragment>)}</p>);
}
