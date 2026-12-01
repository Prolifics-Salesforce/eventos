"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { slotPrefix } from "@/lib/slot";
import { useSlot } from "./slot";

export type ChatMessage = { id: number; kind: "text" | "system"; body: string; at: string; authorId: string | null; author: string | null };

const time = (at: string) => new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit" }).format(new Date(at));
const dayOf = (at: string) => new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short" }).format(new Date(at));
const initials = (name: string | null) => (name ?? "?").split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();

/** The team's group chat. New messages arrive every couple of seconds while the page is open. */
export function RoomChat({ eventId, me, initial }: { eventId: string; me: string; initial: ChatMessage[] }) {
  const slot = useSlot();
  const url = `${slotPrefix(slot)}/api/rooms/${eventId}/messages`;
  const [messages, setMessages] = useState<ChatMessage[]>(initial);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const last = useRef(initial.at(-1)?.id ?? 0);
  const stick = useRef(true);
  const [below, setBelow] = useState(0);

  const pull = useCallback(async () => {
    try {
      const res = await fetch(`${url}?after=${last.current}`, { cache: "no-store" });
      if (!res.ok) return setProblem(res.status === 403 ? "You are no longer on this team." : "Reconnecting…");
      const { messages: fresh } = (await res.json()) as { messages: ChatMessage[] };
      setProblem(null);
      if (fresh.length) {
        last.current = fresh.at(-1)!.id;
        // Reading older messages: say new ones arrived instead of pulling the person down to them.
        if (!stick.current) setBelow((n) => n + fresh.filter((f) => f.authorId !== me).length);
        setMessages((m) => [...m, ...fresh.filter((f) => !m.some((x) => x.id === f.id))]);
      }
    } catch {
      setProblem("Reconnecting…");
    }
  }, [url, me]);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const loop = async () => {
      if (!alive) return;
      if (document.visibilityState === "visible") await pull();
      timer = setTimeout(loop, document.visibilityState === "visible" ? 2000 : 8000);
    };
    timer = setTimeout(loop, 1500);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [pull]);

  useEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body }) });
      if (!res.ok) {
        setProblem("That message did not send. Try again.");
        return;
      }
      setDraft("");
      stick.current = true;
      await pull();
    } finally {
      setSending(false);
    }
  }

  let lastDay = "";
  return (
    <div className="chat">
      <div className="chat-list" ref={list} onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        if (stick.current) setBelow(0);
      }}>
        {messages.length === 0 && <p className="faint small chat-empty">No messages yet. Say hello to the team.</p>}
        {messages.map((m) => {
          const d = dayOf(m.at);
          const divider = d !== lastDay ? <div className="chat-day" key={`d-${m.id}`}><span>{(lastDay = d)}</span></div> : null;
          if (m.kind === "system") return [divider, <div key={m.id} className="chat-sys">{m.body.split("\n").map((l, i) => <span key={i}>{linkify(l)}</span>)}</div>];
          const mine = m.authorId === me;
          return [divider, (
            <div key={m.id} className={`bubble-row ${mine ? "mine" : ""}`}>
              {!mine && <span className="avatar human" title={m.author ?? ""}>{initials(m.author)}</span>}
              <div className="bubble">
                {!mine && <b>{m.author}</b>}
                <p>{linkify(m.body)}</p>
                <time>{time(m.at)}</time>
              </div>
            </div>
          )];
        })}
      </div>
      {below > 0 && (
        <button type="button" className="chat-new" onClick={() => {
          const el = list.current;
          if (el) el.scrollTop = el.scrollHeight;
          stick.current = true;
          setBelow(0);
        }}>{below} new {below === 1 ? "message" : "messages"} ↓</button>
      )}
      {problem && <p className="small chat-problem">{problem}</p>}
      <form className="chat-send" onSubmit={send}>
        <textarea rows={1} value={draft} maxLength={4000} placeholder="Message the team" aria-label="Message the team"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }} />
        <button type="submit" className="primary" disabled={sending || !draft.trim()}>Send</button>
      </form>
    </div>
  );
}

/** Web addresses in a message become links; everything else stays text. */
function linkify(text: string) {
  return text.split(/(https?:\/\/[^\s]+)/g).map((part, i) =>
    /^https?:\/\//.test(part) ? <a key={i} href={part} target="_blank" rel="noopener noreferrer">{part}</a> : part,
  );
}
