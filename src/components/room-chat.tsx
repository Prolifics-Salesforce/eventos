"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { slotPrefix } from "@/lib/slot";
import { useSlot } from "./slot";

export type ChatMessage = { id: number; kind: "text" | "system" | "call"; body: string; at: string; authorId: string | null; author: string | null };

const time = (at: string) => new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit" }).format(new Date(at));
const dayOf = (at: string) => {
  const d = new Date(at);
  const today = new Date();
  const diff = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  return diff === 0 ? "Today" : diff === 1 ? "Yesterday" : new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short" }).format(d);
};
const initials = (name: string | null) => (name ?? "?").split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();
const first = (name: string) => name.split(/\s+/)[0];
function lasted(from: string, to: string): string {
  const s = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000));
  if (s < 60) return "under a minute";
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

type CallMoment = { e: "start" | "join" | "leave" | "end"; name: string | null; video?: boolean };
type Row =
  | { type: "day"; key: string; label: string }
  | { type: "system"; key: string; m: ChatMessage }
  | { type: "call"; key: string; video: boolean; startedBy: string; people: string[]; from: string; to: string | null }
  | { type: "text"; key: string; m: ChatMessage; mine: boolean; head: boolean; tail: boolean };

/** Turns the raw messages into what is drawn: day dividers, one card per call, and runs of messages from one person. */
function arrange(messages: ChatMessage[], me: string): Row[] {
  const rows: Row[] = [];
  let day = "";
  let call: Extract<Row, { type: "call" }> | null = null;
  for (const m of messages) {
    const d = dayOf(m.at);
    if (d !== day) {
      rows.push({ type: "day", key: `d${m.id}`, label: (day = d) });
      call = null;
    }
    // Calls made before calls had their own kind of message were written as plain lines; read those the same way.
    const old = m.kind === "system" ? m.body.match(/^(.+?) (started a (?:(voice|video) )?call|joined the call|left the call)\.( The call has ended\.)?$/) : null;
    if (m.kind === "call" || old) {
      let moment: CallMoment;
      if (old) moment = { e: old[4] ? "end" : old[2].startsWith("started") ? "start" : old[2].startsWith("joined") ? "join" : "leave", name: old[1], video: old[3] === "video" };
      else {
        try {
          moment = JSON.parse(m.body) as CallMoment;
        } catch {
          continue;
        }
      }
      if (moment.e === "start" || !call || call.to) {
        call = { type: "call", key: `c${m.id}`, video: !!moment.video, startedBy: moment.name ?? "Someone", people: [], from: m.at, to: null };
        rows.push(call);
      }
      if (moment.video) call.video = true;
      if (moment.name && !call.people.includes(moment.name)) call.people.push(moment.name);
      if (moment.e === "end") call.to = m.at;
      continue;
    }
    if (m.kind === "system") {
      rows.push({ type: "system", key: `s${m.id}`, m });
      continue;
    }
    const prev = rows.at(-1);
    const joins = prev?.type === "text" && prev.m.authorId === m.authorId && new Date(m.at).getTime() - new Date(prev.m.at).getTime() < 5 * 60_000;
    if (joins && prev?.type === "text") prev.tail = false;
    rows.push({ type: "text", key: `t${m.id}`, m, mine: m.authorId === me, head: !joins, tail: true });
  }
  // A call with no end that is not the latest thing said about calls was cut off; only the last one can still be going.
  const calls = rows.filter((r): r is Extract<Row, { type: "call" }> => r.type === "call");
  for (const c of calls.slice(0, -1)) if (!c.to) c.to = c.from;
  return rows;
}

/** The team's group chat. New messages arrive every couple of seconds while the page is open. */
export function RoomChat({ eventId, me, initial }: { eventId: string; me: string; initial: ChatMessage[] }) {
  const slot = useSlot();
  const url = `${slotPrefix(slot)}/api/rooms/${eventId}/messages`;
  const [messages, setMessages] = useState<ChatMessage[]>(initial);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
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
        const fromOthers = fresh.filter((f) => f.kind === "text" && f.authorId !== me).length;
        // Reading older messages: say new ones arrived instead of pulling the person down to them.
        if (!stick.current) setBelow((n) => n + fromOthers);
        // Lets the room's "Chat" button show a count while the chat is closed on a phone.
        if (fromOthers) window.dispatchEvent(new CustomEvent("room:new", { detail: fromOthers }));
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
      if (box.current) box.current.style.height = "";
      stick.current = true;
      await pull();
    } finally {
      setSending(false);
      box.current?.focus();
    }
  }

  const rows = useMemo(() => arrange(messages, me), [messages, me]);
  return (
    <div className="chat">
      <div className="chat-list" ref={list} onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        if (stick.current) setBelow(0);
      }}>
        {messages.length === 0 && <div className="chat-empty"><b>No messages yet</b><span>Say hello. Everyone on the team sees what is written here.</span></div>}
        {rows.map((r) => {
          if (r.type === "day") return <div className="chat-day" key={r.key}><span>{r.label}</span></div>;
          if (r.type === "system") return <div key={r.key} className="chat-sys">{r.m.body.split("\n").map((l, i) => <span key={i}>{linkify(l)}</span>)}</div>;
          if (r.type === "call") {
            const others = r.people.filter((p) => p !== r.startedBy);
            return (
              <div key={r.key} className={`call-card ${r.to ? "" : "live"}`}>
                <span className="call-ico" aria-hidden>{r.video ? <VideoIcon /> : <PhoneIcon />}</span>
                <span className="call-what">
                  <b>{r.video ? "Video call" : "Voice call"}{!r.to && <em>live now</em>}</b>
                  <span>{first(r.startedBy)} started it{others.length ? `, ${others.map(first).join(", ")} joined` : r.to ? ", no one else joined" : ""}</span>
                </span>
                <span className="call-when">{time(r.from)}{r.to && r.to !== r.from ? <small>{lasted(r.from, r.to)}</small> : null}</span>
              </div>
            );
          }
          return (
            <div key={r.key} className={`bubble-row ${r.mine ? "mine" : ""} ${r.head ? "head" : ""} ${r.tail ? "tail" : ""}`}>
              {!r.mine && (r.tail ? <span className="avatar human" title={r.m.author ?? ""}>{initials(r.m.author)}</span> : <span className="avatar-gap" />)}
              <div className="bubble">
                {!r.mine && r.head && <b>{r.m.author}</b>}
                <p>{linkify(r.m.body)}</p>
                <time>{time(r.m.at)}</time>
              </div>
            </div>
          );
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
        <textarea ref={box} rows={1} value={draft} maxLength={4000} placeholder="Message the team" aria-label="Message the team"
          onChange={(e) => {
            setDraft(e.target.value);
            e.target.style.height = "";
            e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }} />
        <button type="submit" className="primary send" disabled={sending || !draft.trim()} aria-label="Send" title="Send (Enter)">
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M17 3 9 11M17 3l-5 14-3-6-6-3z" /></svg>
        </button>
      </form>
    </div>
  );
}

export const PhoneIcon = () => (
  <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6.6 3.2 4.4 3.6a1.5 1.5 0 0 0-1.2 1.7c.8 6 5.5 10.700 11.500 11.500a1.5 1.5 0 0 0 1.700-1.200l.4-2.200a1 1 0 0 0-.6-1.100l-2.700-1.100a1 1 0 0 0-1.100.3l-1 1.200a8 8 0 0 1-3.600-3.600l1.200-1a1 1 0 0 0 .3-1.100L7.700 3.800a1 1 0 0 0-1.100-.6z" /></svg>
);
export const VideoIcon = () => (
  <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="2.500" y="5" width="10.500" height="10" rx="2.200" /><path d="m13 8.700 4.500-2.500v7.600L13 11.300" /></svg>
);

/** Web addresses in a message become links; everything else stays text. */
function linkify(text: string): ReactNode[] {
  return text.split(/(https?:\/\/[^\s]+)/g).map((part, i) =>
    /^https?:\/\//.test(part) ? <a key={i} href={part} target="_blank" rel="noopener noreferrer">{part.replace(/^https?:\/\/(www\.)?/, "").slice(0, 48)}{part.length > 60 ? "…" : ""}</a> : part,
  );
}
