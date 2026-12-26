import type { Page } from "playwright";
import type { Reading, ScreenAgent } from "@/operator/agent";
import type { Computer } from "@/operator/computer";
import type { Cell, ScreenId, Step } from "@/operator/screens";

const TITLES: Record<ScreenId, string> = {
  case: "פרטים", case_edit: "עריכה", policies: "פוליסות", consents: "הרשאות",
  signature_link: "קישור לחתימה", documents: "מסמכים", notes: "הערות", note_edit: "הערה חדשה",
};
const TABS = { policies: "פוליסות", consents: "הרשאות", documents: "מסמכים", notes: "הערות" };
const cell = (v: string): Cell => (v ? { state: "value", value: v } : { state: "empty", value: null });

/** מחליף את המודל בבדיקות מול מסכי הדמה: אותם צעדים, בלי עלות ובלי אקראיות. */
export class ScriptedAgent implements ScreenAgent {
  readonly page: Page;
  /** מאפשר לבדיקה לדמות מודל שעושה משהו אחר ממה שביקשו. */
  override: Partial<Record<Step["kind"], (page: Page) => Promise<void>>> = {};
  constructor(computer: Computer) { this.page = computer.page; }

  async act(step: Step): Promise<void> {
    const p = this.page;
    const custom = this.override[step.kind];
    if (custom) return custom(p);
    const go = async (selector: string) => { if (await p.locator(selector).count()) await p.locator(selector).first().click({ force: true, timeout: 3000 }); };
    switch (step.kind) {
      case "open_case":
        if (!(await p.locator("input[name=q]").count())) return;
        await p.fill("input[name=q]", step.idNumber);
        await p.press("input[name=q]", "Enter");
        await p.waitForURL(/q=/);
        return go("[data-hit]");
      case "open_tab": return go(`nav a:text-is("${TABS[step.tab]}")`);
      case "next_page": return go("[data-next]");
      case "open_edit": return go("[data-edit]");
      case "fill_field": return p.fill(`input[name=${step.field}]`, step.value);
      case "open_new_note": return go("[data-new]");
      case "fill_note": return p.fill("textarea", step.text);
      case "show_signature_link": return go(`[data-show=${step.consent}]`);
      case "commit":
        if (step.what === "create_signature_link") return go(`button[value=${step.consent}]`);
        if (step.what === "upload_file") {
          const loaded = p.waitForResponse((r) => r.request().method() === "POST");
          await go('button:text-is("העלאת קובץ")');
          await loaded;
          return;
        }
        return go('button:text-is("שמירה")');
    }
  }

  async read<S extends ScreenId>(screen: S): Promise<Reading<S>> {
    const p = this.page;
    const title = await p.locator("main").getAttribute("data-screen").catch(() => null);
    if (title === "כניסה") return { at: "login" };
    if (title !== TITLES[screen] || (await p.locator("[data-popup]").count())) return { at: "other" };
    const text = async (s: string) => cell((await p.locator(s).first().innerText()).trim());
    const input = async (n: string) => cell(await p.locator(`[name=${n}]`).inputValue());
    const rows = await p.locator("[data-row]").evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => (td as HTMLElement).innerText.trim())));
    const attr = (s: string, a: string) => p.locator(s).evaluateAll((els, name) => els.map((e) => e.getAttribute(name)!), a);
    const read: Record<ScreenId, () => Promise<object>> = {
      case: async () => ({ fullName: await text("h1"), fields: { phone: await text("[data-field=phone]"), birthDate: await text("[data-field=birthDate]"), idIssueDate: await text("[data-field=idIssueDate]") } }),
      case_edit: async () => ({ fields: { phone: await input("phone"), birthDate: await input("birthDate"), idIssueDate: await input("idIssueDate") } }),
      policies: async () => ({
        rows: rows.map(([a, b, c, d, e, f]) => ({ insurer: cell(a), branch: cell(b), policyNumber: cell(c), premium: cell(d), startsOn: cell(e), endsOn: cell(f) })),
        hasMore: (await p.locator("[data-next]").count()) > 0,
      }),
      consents: async () => {
        const [kinds, statuses] = [await attr("[data-row] [data-kind]", "data-kind"), await attr("[data-status]", "data-status")];
        return { rows: kinds.map((kind, i) => ({ kind, status: statuses[i] })) };
      },
      signature_link: async () => ({ kind: (await attr("h2[data-kind]", "data-kind"))[0] }),
      documents: async () => ({ rows: rows.map(([name]) => ({ name: cell(name) })) }),
      notes: async () => ({ rows: rows.map(([t]) => ({ text: cell(t) })) }),
      note_edit: async () => ({ text: await input("text") }),
    };
    return { at: "expected", data: { idNumber: await text("[data-id]"), ...(await read[screen]()) } as never };
  }
}
