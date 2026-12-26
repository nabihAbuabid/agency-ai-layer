import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * מסכי דמה של שורנס, עם לקוחות מומצאים בלבד. המבנה משוער: עוד לא ראינו את המסכים האמיתיים,
 * והם יותאמו אחרי הניסוי על לקוח הבדיקה (ה2).
 */

type Policy = { insurer: string; branch: string; number: string; premium: string; start: string; end: string };
export type MockCustomer = {
  idNumber: string; name: string; phone: string; birthDate: string; idIssueDate: string;
  policies: Policy[]; consents: { kind: string; status: "pending" | "signed"; token: string }[];
  documents: string[]; notes: string[];
};
/** תקלות שאפשר להפעיל כדי לבדוק שהמפעיל נעצר. */
export type Faults = { outage?: boolean; loggedOut?: boolean; popup?: boolean; wrongCustomer?: boolean; loseSaves?: boolean };

const KINDS: Record<string, string> = { maslaka: "נספח א' (מסלקה)", policies: "נספח ב' (פוליסות)", har_habituach: "נספח ה' (הר הביטוח)" };
const PAGE = 5;

export function demoCustomers(): MockCustomer[] {
  const policy = (i: number): Policy => ({
    insurer: ["חברה א", "חברה ב", "חברה ג"][i % 3], branch: ["רכב", "דירה", "בריאות", "חיים"][i % 4],
    number: `P-${1000 + i}`, premium: `${40 + i * 5}.00`, start: "01/01/2026", end: "31/12/2026",
  });
  return [
    { idNumber: "111111118", name: "ישראלה בדיקה", phone: "", birthDate: "03/04/1981", idIssueDate: "", policies: Array.from({ length: 12 }, (_, i) => policy(i)), consents: [], documents: [], notes: [] },
    { idNumber: "222222226", name: "דוגמה מומצא", phone: "052-1111111", birthDate: "10/10/1975", idIssueDate: "01/02/2018", policies: [policy(1)], consents: [], documents: ["פוליסה ישנה.pdf"], notes: [] },
  ];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const STYLE = `body{font:16px system-ui;margin:0;background:#f2f4f8}header{background:#1f3b6f;color:#fff;padding:12px 24px}
main{padding:24px;max-width:1100px}nav a{margin-inline-end:18px}table{border-collapse:collapse;margin:16px 0;background:#fff}
td,th{border:1px solid #ccd;padding:8px 12px;text-align:start}label{display:block;margin:12px 0}input,textarea{font:inherit;padding:6px;min-width:320px}
button{font:inherit;padding:8px 18px;margin:4px}dialog{padding:30px;font-size:18px}`;

export async function startMockSurense(options: { port?: number; customers?: MockCustomer[] } = {}) {
  const state = { customers: options.customers ?? demoCustomers(), faults: {} as Faults };

  const layout = (title: string, body: string) => `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><title>${title}</title>
    <style>${STYLE}</style><header>שורנס (דמה לבדיקות)</header><main data-screen="${title}">${body}</main>
    ${state.faults.popup ? "<dialog open data-popup>עדכון מערכת חשוב. יש לאשר את התנאים החדשים כדי להמשיך</dialog>" : ""}</html>`;
  const head = (c: MockCustomer) => `<h1>${esc(c.name)}</h1><p>ת"ז: <b data-id>${c.idNumber}</b></p>`;
  const tabs = (c: MockCustomer) => `<nav><a href="/c/${c.idNumber}">פרטים</a><a href="/c/${c.idNumber}/policies">פוליסות</a>
    <a href="/c/${c.idNumber}/consents">הרשאות</a><a href="/c/${c.idNumber}/documents">מסמכים</a><a href="/c/${c.idNumber}/notes">הערות</a></nav>`;
  const table = (heads: string[], rows: string[][]) => `<table><tr>${heads.map((h) => `<th>${h}</th>`).join("")}</tr>${
    rows.map((r) => `<tr data-row>${r.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("")}</table>`;

  async function handle(req: IncomingMessage): Promise<{ status?: number; html?: string; redirect?: string }> {
    if (state.faults.outage) return { status: 503, html: layout("תקלה", "<h1>השירות אינו זמין</h1>") };
    if (state.faults.loggedOut) return { html: layout("כניסה", "<h1>כניסה למערכת</h1><label>סיסמה <input type=password></label>") };
    const url = new URL(req.url ?? "/", "http://mock");
    const [, root, idNumber, tab, extra] = url.pathname.split("/");
    if (!root) {
      const q = url.searchParams.get("q");
      const hits = q ? state.customers.filter((c) => c.idNumber === q) : [];
      return { html: layout("חיפוש לקוח", `<h1>חיפוש לקוח</h1><form><label>תעודת זהות <input name="q" value="${esc(q ?? "")}"></label><button>חיפוש</button></form>
        ${q ? table(["שם", 'ת"ז'], hits.map((c) => [`<a data-hit href="/c/${c.idNumber}">${esc(c.name)}</a>`, c.idNumber])) : ""}
        ${q && !hits.length ? "<p>לא נמצאו לקוחות</p>" : ""}`) };
    }
    const c = root === "c" ? state.customers.find((x) => (state.faults.wrongCustomer ? x.idNumber !== idNumber : x.idNumber === idNumber)) : undefined;
    if (!c) return { status: 404, html: layout("לא נמצא", "<h1>הדף לא נמצא</h1>") };
    const base = `/c/${idNumber}`;

    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const form = await new Response(Buffer.concat(chunks), { headers: { "content-type": req.headers["content-type"] ?? "" } }).formData();
      const get = (k: string) => String(form.get(k) ?? "");
      if (!state.faults.loseSaves) {
        if (tab === "edit") Object.assign(c, { phone: get("phone"), birthDate: get("birthDate"), idIssueDate: get("idIssueDate") });
        if (tab === "consents") c.consents.push({ kind: get("kind"), status: "pending", token: randomUUID() });
        if (tab === "notes") c.notes.push(get("text"));
        const file = form.get("file");
        if (tab === "documents" && file instanceof File) c.documents.push(file.name);
      }
      return { redirect: tab === "edit" ? base : `${base}/${tab}` };
    }

    switch (tab) {
      case undefined:
        return { html: layout("פרטים", `${head(c)}${tabs(c)}<table>${([["phone", "טלפון נייד"], ["birthDate", "תאריך לידה"], ["idIssueDate", "תאריך הנפקת תעודת זהות"]] as const)
          .map(([k, l]) => `<tr><th>${l}</th><td data-field="${k}">${esc(c[k])}</td></tr>`).join("")}</table><a data-edit href="${base}/edit">עריכה</a>`) };
      case "edit":
        return { html: layout("עריכה", `${head(c)}<form method="post"><label>טלפון נייד <input name="phone" value="${esc(c.phone)}"></label>
          <label>תאריך לידה <input name="birthDate" value="${esc(c.birthDate)}"></label>
          <label>תאריך הנפקת תעודת זהות <input name="idIssueDate" value="${esc(c.idIssueDate)}"></label><button>שמירה</button></form>`) };
      case "policies": {
        const page = Number(url.searchParams.get("page") ?? 0);
        const more = c.policies.length > (page + 1) * PAGE;
        return { html: layout("פוליסות", `${head(c)}${tabs(c)}${table(["חברה", "ענף", "מספר", "פרמיה", "תחילה", "סיום"],
          c.policies.slice(page * PAGE, (page + 1) * PAGE).map((p) => [p.insurer, p.branch, p.number, p.premium, p.start, p.end].map(esc)))}
          ${more ? `<a data-next href="?page=${page + 1}">הבא</a>` : "<p>סוף הרשימה</p>"}`) };
      }
      case "consents": {
        const shown = c.consents.find((x) => x.kind === extra && x.status === "pending");
        if (extra) {
          return shown ? { html: layout("קישור לחתימה", `${head(c)}<h2 data-kind="${shown.kind}">${KINDS[shown.kind]}</h2>
            <label>קישור <input readonly value="https://sign.example.test/${shown.token}"></label>`) } : { status: 404, html: layout("לא נמצא", "") };
        }
        return { html: layout("הרשאות", `${head(c)}${tabs(c)}${table(["סוג", "מצב", ""], c.consents.map((x) => [
          `<span data-kind="${x.kind}">${KINDS[x.kind]}</span>`, `<span data-status="${x.status}">${x.status === "signed" ? "נחתם" : "ממתין לחתימה"}</span>`,
          x.status === "pending" ? `<a data-show="${x.kind}" href="${base}/consents/${x.kind}">הצגת קישור</a>` : ""]))}
          ${Object.entries(KINDS).map(([k, l]) => `<form method="post"><button name="kind" value="${k}">יצירת קישור: ${l}</button></form>`).join("")}`) };
      }
      case "documents":
        return { html: layout("מסמכים", `${head(c)}${tabs(c)}${table(["שם הקובץ"], c.documents.map((d) => [esc(d)]))}
          <form method="post" enctype="multipart/form-data"><input type="file" name="file" hidden onchange="this.form.submit()">
          <button type="button" onclick="this.previousElementSibling.click()">העלאת קובץ</button></form>`) };
      case "notes":
        return { html: extra === "new"
          ? layout("הערה חדשה", `${head(c)}<form method="post" action="${base}/notes"><label>טקסט <textarea name="text"></textarea></label><button>שמירה</button></form>`)
          : layout("הערות", `${head(c)}${tabs(c)}${table(["הערה"], c.notes.map((n) => [esc(n)]))}<a data-new href="${base}/notes/new">הערה חדשה</a>`) };
    }
    return { status: 404, html: layout("לא נמצא", "") };
  }

  const server = createServer((req, res) => {
    handle(req).then(
      ({ status = 200, html, redirect }) => redirect
        ? res.writeHead(303, { location: encodeURI(redirect) }).end()
        : res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(html),
      () => res.writeHead(500).end(),
    );
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    state,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
