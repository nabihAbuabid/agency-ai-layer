import Anthropic from "@anthropic-ai/sdk";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { ClaudeAgent } from "@/operator/claude-agent";
import { Computer } from "@/operator/computer";
import type { Step } from "@/operator/screens";

/** בודק את הגבולות סביב המודל מול תשובות כתובות מראש, בלי לפנות לשירות. */
let browser: Browser, computer: Computer;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser.close(); });
beforeEach(async () => {
  computer = await Computer.attach(await browser.newContext(), "http://127.0.0.1:1/", { waitForIdle: false });
  await computer.page.setContent(`<body style="margin:0"><form onsubmit="window.sent=true;return false">
    <input style="position:absolute;left:0;top:0;width:300px;height:40px" value="ישן"></form>`);
});

const signal = new AbortController().signal;
const step: Step = { kind: "fill_field", field: "phone", value: "050-0000001" };
const value = () => computer.page.locator("input").inputValue();
const sent = () => computer.page.evaluate(() => Boolean((window as unknown as { sent?: boolean }).sent));

type Call = [name: string, input?: object];
type Turn = Call[] | { stop: string; text?: string } | Error;
function fake(...turns: Turn[]) {
  const requests: Anthropic.MessageCreateParams[] = [];
  const client = { messages: { create: async (params: Anthropic.MessageCreateParams) => {
    requests.push(JSON.parse(JSON.stringify(params)));
    const turn = turns.shift() ?? { stop: "end_turn" };
    if (turn instanceof Error) throw turn;
    return Array.isArray(turn)
      ? { stop_reason: "tool_use", content: turn.map(([name, input = {}], i) => ({ type: "tool_use", id: `t${requests.length}-${i}`, name, input, toolset_name: "computer" })) }
      : { stop_reason: turn.stop, content: [{ type: "text", text: turn.text ?? "" }] };
  } } } as unknown as Pick<Anthropic, "messages">;
  const results = (n: number) => (requests[n].messages.at(-1)!.content as Anthropic.ToolResultBlockParam[]);
  return { agent: new ClaudeAgent(computer, client), requests, results };
}

describe("מודל שמפעיל את המסך", () => {
  test("מבצע את הצעד ומחזיר תוצאה לכל פעולה", async () => {
    const f = fake([["triple_click", { coordinate: [50, 20] }], ["type", { text: "050-0000001" }], ["screenshot"]]);
    await f.agent.act(step, signal);
    expect(await value()).toBe("050-0000001");
    expect(f.results(1).map((r) => [r.toolset_name, Boolean(r.is_error)])).toEqual([["computer", false], ["computer", false], ["computer", false]]);
    expect(f.results(1)[2].content).toMatchObject([{ type: "image" }]);
  });

  test("הקלדת טקסט אחר נדחית, והפעולות שאחריה לא מבוצעות", async () => {
    const f = fake([["triple_click", { coordinate: [50, 20] }], ["type", { text: "אחר" }], ["type", { text: "050-0000001" }]]);
    await f.agent.act(step, signal);
    expect(await value()).toBe("ישן");
    expect(f.results(1).map((r) => Boolean(r.is_error))).toEqual([false, true, true]);
    expect(f.results(1)[2].content).toBe("Not executed: an earlier computer action in this turn failed.");
  });

  test("Enter, מחיקה וגרירה חסומים בזמן מילוי, ואחרי שלוש דחיות נעצרים", async () => {
    const f = fake([["left_click", { coordinate: [50, 20] }], ["key", { text: "Return" }]], [["key", { text: "Delete" }]], [["left_click_drag", {}]]);
    await expect(f.agent.act(step, signal)).rejects.toMatchObject({ code: "ACTION_DENIED", permanent: true });
    expect([await value(), await sent()]).toEqual(["ישן", false]);
  });

  test("Enter מותר בצעד שמירה", async () => {
    await fake([["left_click", { coordinate: [50, 20] }], ["key", { text: "Return" }]]).agent.act({ kind: "commit", what: "save_field" }, signal);
    expect(await sent()).toBe(true);
  });

  test("סירוב, קטיעה, תקלת שירות ולולאה אינסופית נעצרים עם סיבה", async () => {
    const act = (...turns: Turn[]) => fake(...turns).agent.act(step, signal);
    await expect(act({ stop: "refusal" })).rejects.toMatchObject({ code: "MODEL_REFUSED", permanent: true });
    await expect(act({ stop: "max_tokens" })).rejects.toMatchObject({ code: "MODEL_STOPPED", permanent: false });
    const overloaded = Anthropic.APIError.generate(529, { error: { message: "123456789" } }, "123456789", new Headers());
    await expect(act(overloaded)).rejects.toMatchObject({ code: "MODEL_UNAVAILABLE", message: expect.not.stringContaining("123456789") });
    await expect(act(...Array.from({ length: 30 }, (): Turn => [["screenshot"]]))).rejects.toMatchObject({ code: "TOO_MANY_STEPS" });
  });

  test("קריאת מסך: רק מבנה תקין מתקבל", async () => {
    const read = (body: unknown, stop = "end_turn") =>
      fake({ stop, text: typeof body === "string" ? body : JSON.stringify(body) }).agent.read("documents", signal);
    const data = { idNumber: { state: "value", value: "111111118" }, rows: [{ name: { state: "unclear", value: null } }] };
    expect(await read({ at: "expected", data })).toEqual({ at: "expected", data });
    expect(await read({ at: "login", data: null })).toEqual({ at: "login" });
    expect(await read({ at: "expected", data: null })).toEqual({ at: "other" });
    await expect(read({ at: "expected", data: { rows: [] } })).rejects.toMatchObject({ code: "MODEL_OUTPUT", permanent: false });
    await expect(read("", "schema_enforcement_failed")).rejects.toMatchObject({ code: "MODEL_STOPPED" });
  });
});
