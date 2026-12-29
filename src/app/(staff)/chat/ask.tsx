"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import type { ChatEvent } from "@/chat/engine";
import { Answer } from "../../answer";

type Live = { question: string; text: string; status: string };

/** תיבת השאלה, והתשובה בזמן שהיא נכתבת. אחרי הסיום הדף נטען מחדש ומציג את מה שנשמר. */
export function Ask({ conversationId, customerId, failed, waiting }: {
  conversationId?: string; customerId?: string; failed?: { id: string; question: string }; waiting: boolean;
}) {
  const router = useRouter();
  const [live, setLive] = useState<Live | null>(null);
  const [error, setError] = useState("");
  const [question, setQuestion] = useState("");
  const [refreshing, startRefresh] = useTransition();
  const end = useRef<HTMLDivElement>(null);
  const busy = live !== null || refreshing || waiting;

  // שיחה קיימת נפתחת בסופה.
  useEffect(() => { if (conversationId) end.current?.scrollIntoView({ block: "center" }); }, [conversationId]);
  useEffect(() => { if (live) end.current?.scrollIntoView({ block: "nearest" }); }, [live]);
  // העובד חזר לשיחה לפני שהתשובה הסתיימה.
  useEffect(() => {
    if (!waiting || live) return;
    const timer = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(timer);
  }, [waiting, live, router]);

  async function send(text: string, body: object) {
    setError("");
    setLive({ question: text, text: "", status: "חושב" });
    let id = conversationId, message = "", finished = false;
    const on = (event: ChatEvent) => {
      if (event.type === "start") { id = event.conversationId; setQuestion(""); }
      else if (event.type === "status") setLive((l) => l && { ...l, status: event.text });
      else if (event.type === "text") setLive((l) => l && { ...l, text: l.text + event.text });
      else if (event.type === "reset") setLive((l) => l && { ...l, text: "" });
      else { finished = true; if (event.type === "error") message = event.message; }
    };
    try {
      const response = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!response.ok || !response.body) {
        message = (await response.json().catch(() => null))?.message ?? "השאלה לא נשלחה. אפשר לנסות שוב.";
      } else {
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        for (let rest = "", part = await reader.read(); !part.done; part = await reader.read()) {
          const lines = (rest + part.value).split("\n");
          rest = lines.pop()!;
          for (const line of lines) on(JSON.parse(line) as ChatEvent);
        }
        if (!finished) message = "החיבור נותק. אם התשובה הסתיימה, היא תופיע כאן.";
      }
    } catch {
      message = "החיבור נותק. אם השאלה נשלחה, התשובה תופיע כאן.";
    }
    startRefresh(() => {
      if (id && id !== conversationId) router.replace(`/chat/${id}`);
      else router.refresh();
      setLive(null);
      setError(message);
    });
  }

  const submit = () => {
    const text = question.trim();
    if (text && !busy) void send(text, { question: text, conversationId, customerId: conversationId ? undefined : customerId });
  };

  return (
    <>
      {live && <>
        {live.question !== failed?.question && <div className="bubble mine">{live.question}</div>}
        <div className="bubble">{live.text ? <Answer text={live.text} /> : <p className="muted" role="status">{live.status}…</p>}</div>
      </>}
      {waiting && !live && <p className="muted" role="status">הסוכן עדיין עונה…</p>}
      {error && <p className="warn" role="alert">{error}</p>}
      {failed && !live && <p className="warn">השאלה האחרונה לא נענתה.{" "}
        <button type="button" className="quiet" disabled={busy} onClick={() => void send(failed.question, { retry: failed.id })}>לנסות שוב</button></p>}
      <div ref={end} />
      <form className="ask" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="row">
          <label>שאלה<textarea value={question} rows={2} maxLength={2000} onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} /></label>
          <button disabled={busy || !question.trim()}>שליחה</button>
        </div>
      </form>
    </>
  );
}
