import type Anthropic from "@anthropic-ai/sdk";

type Call = [name: string, input: object];
export type Reply = string | Call[] | { stop: string; text?: string } | Error;

/** מודל עם תשובות כתובות מראש. שומר את הבקשות שקיבל, כדי לבדוק מה נשלח אליו. */
export function fakeClaude(...replies: (Reply | (() => Reply | Promise<Reply>))[]) {
  const requests: Anthropic.MessageCreateParams[] = [];
  const client = { messages: { stream: (params: Anthropic.MessageCreateParams) => {
    requests.push(JSON.parse(JSON.stringify(params)));
    const n = requests.length;
    const next = replies.shift() ?? "סוף";
    const message = (async () => {
      const reply = typeof next === "function" ? await next() : next;
      if (reply instanceof Error) throw reply;
      const usage = { input_tokens: 10, output_tokens: 5 };
      if (Array.isArray(reply)) return { stop_reason: "tool_use", usage, content: reply.map(([name, input], i) => ({ type: "tool_use", id: `t${n}-${i}`, name, input })) };
      const { stop, text } = typeof reply === "string" ? { stop: "end_turn", text: reply } : reply;
      return { stop_reason: stop, usage, content: text ? [{ type: "text", text }] : [] };
    })();
    message.catch(() => {});
    return {
      async *[Symbol.asyncIterator]() {
        for (const block of (await message).content) if ("text" in block) yield { type: "content_block_delta", delta: { type: "text_delta", text: block.text } };
      },
      finalMessage: () => message,
    };
  } } } as unknown as Pick<Anthropic, "messages">;
  /** תוצאות הכלים שנשלחו למודל בבקשה ה-n. */
  const results = (n: number) => (requests[n].messages.at(-1)!.content as Anthropic.ToolResultBlockParam[]).map((r) => ({ error: Boolean(r.is_error), text: String(r.content) }));
  return { client, requests, results };
}
