import { chromium } from "playwright";
import { closePools } from "@/db/context";
import { env } from "@/env";
import { ClaudeAgent } from "@/operator/claude-agent";
import { Computer } from "@/operator/computer";
import { surenseHandlers } from "@/operator/handlers";
import { runLoop, type Handler } from "@/queue/runner";

async function main() {
  const agencyId = process.env.WORKER_AGENCY_ID || undefined;
  const browserUrl = process.env.SURENSE_BROWSER_URL;
  let handlers: Record<string, Handler> = {};
  let close = async () => {};
  if (browserUrl) {
    // הדפדפן מחובר לחשבון של סוכנות אחת, ואסור לבצע בו משימה של סוכנות אחרת.
    if (!agencyId) throw new Error("SURENSE_BROWSER_URL requires WORKER_AGENCY_ID");
    const browser = await chromium.connectOverCDP(browserUrl);
    const computer = await Computer.attach(browser.contexts()[0], env("SURENSE_URL"));
    handlers = surenseHandlers({ computer, agent: new ClaudeAgent(computer) });
    close = async () => { await computer.close(); await browser.close(); };
  }
  if (Object.keys(handlers).length === 0) throw new Error("No job handlers are configured. Set SURENSE_BROWSER_URL");

  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stop.abort());
  console.log(`worker: started${agencyId ? ` for agency ${agencyId}` : ""}`);
  await runLoop({ handlers, agencyId }, stop.signal);
  await close();
  await closePools();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
