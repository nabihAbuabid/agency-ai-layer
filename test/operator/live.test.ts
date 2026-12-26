import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe } from "vitest";
import { startMockSurense } from "@/mock-surense/server";
import { ClaudeAgent } from "@/operator/claude-agent";
import { Computer } from "@/operator/computer";
import { Surense } from "@/operator/surense";
import { operatorContract, type Target } from "./contract";

/**
 * אותן בדיקות עם המודל האמיתי. עולה כסף, ולכן רץ רק כשמבקשים:
 * LIVE_OPERATOR=mock     המודל מול מסכי הדמה.
 * LIVE_OPERATOR=surense  המודל מול לקוח הבדיקה בשורנס. כותב לתיק, ולכן רק לקוח בדיקה.
 *                        דורש SURENSE_BROWSER_URL, SURENSE_URL, SURENSE_TEST_ID, SURENSE_MISSING_ID.
 */
const mode = process.env.LIVE_OPERATOR;

describe.runIf(mode === "mock" || mode === "surense")(`המודל האמיתי מול ${mode}`, () => {
  let browser: Browser, close = async () => {}, target: Target;
  beforeAll(async () => {
    const need = (n: string) => process.env[n] ?? (() => { throw new Error(`Missing ${n}`); })();
    let computer: Computer, id: string, missingId: string;
    if (mode === "surense") {
      browser = await chromium.connectOverCDP(need("SURENSE_BROWSER_URL"));
      computer = await Computer.attach(browser.contexts()[0], need("SURENSE_URL"));
      [id, missingId] = [need("SURENSE_TEST_ID"), need("SURENSE_MISSING_ID")];
    } else {
      browser = await chromium.launch();
      const mock = await startMockSurense();
      close = mock.close;
      computer = await Computer.attach(await browser.newContext(), mock.url);
      [id, missingId] = [mock.state.customers[0].idNumber, "333333334"];
    }
    const agent = new ClaudeAgent(computer);
    target = { missingId, surense: (n = id) => new Surense(computer, agent, n, new AbortController().signal) };
  });
  afterAll(async () => { await browser?.close(); await close(); });
  operatorContract(() => target);
});
