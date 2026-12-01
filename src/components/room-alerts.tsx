"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { slotPath, slotPrefix, unslotted } from "@/lib/slot";
import { useSlot } from "./slot";

type Call = { eventId: string; event: string; people: string[]; video: boolean; since: string };
type Msg = { id: number; eventId: string; event: string; author: string | null; body: string };
type Toast = { key: string; eventId: string; title: string; body: string };

/** A short two-note chime, made in the browser. Browsers may refuse sound before the page has been clicked; that is fine. */
function chime(times = 1) {
  try {
    const ac = new AudioContext();
    for (let i = 0; i < times; i++) {
      for (const [freq, at] of [[880, 0], [1320, 0.18]] as const) {
        const o = ac.createOscillator();
        const g = ac.createGain();
        o.frequency.value = freq;
        o.connect(g).connect(ac.destination);
        const t = ac.currentTime + i * 0.9 + at;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
        o.start(t);
        o.stop(t + 0.4);
      }
    }
    setTimeout(() => void ac.close(), times * 1000 + 500);
  } catch { /* no sound */ }
}

function desktop(title: string, body: string, href: string) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted" || document.visibilityState === "visible") return;
  try {
    const n = new Notification(title, { body, icon: "/icon.png", tag: href });
    n.onclick = () => {
      window.focus();
      location.href = href;
    };
  } catch { /* some browsers only allow notifications from a service worker */ }
}

/**
 * Alerts on every console page: a call going on in one of your team rooms, with a button to join it,
 * and a pop-up for each new chat message (not for the room you are looking at). With the browser's
 * permission, the same alerts appear as desktop notifications while the tab is in the background.
 */
export function RoomAlerts() {
  const slot = useSlot();
  const router = useRouter();
  const path = unslotted(usePathname());
  const [calls, setCalls] = useState<Call[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [askAlerts, setAskAlerts] = useState(false);
  const latest = useRef(0);
  const known = useRef<Set<string>>(new Set());
  const first = useRef(true);
  const pathRef = useRef(path);
  pathRef.current = path;
  const unread = useRef(0);

  useEffect(() => {
    if (typeof Notification !== "undefined" && Notification.permission === "default" && !localStorage.getItem("eventos.alerts.asked")) setAskAlerts(true);
  }, []);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const base = document.title.replace(/^\(\d+\) /, "");
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        unread.current = 0;
        document.title = base;
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    const look = async () => {
      try {
        const res = await fetch(`${slotPrefix(slot)}/api/rooms/pulse?after=${latest.current}`, { cache: "no-store" });
        if (res.ok && alive) {
          const data = (await res.json()) as { latest: number; calls: Call[]; messages: Msg[] };
          // Calls: announce each one once, when it starts or when this page first sees it.
          for (const c of data.calls) {
            if (known.current.has(c.eventId)) continue;
            known.current.add(c.eventId);
            const href = slotPath(`/rooms/${c.eventId}`, slot);
            if (!first.current || Date.now() - new Date(c.since).getTime() < 60_000) chime(2);
            desktop(`${c.people[0]} is on a ${c.video ? "video" : "voice"} call`, `${c.event}. Open the room to join.`, href);
          }
          for (const id of [...known.current]) if (!data.calls.some((c) => c.eventId === id)) known.current.delete(id);
          setCalls(data.calls);
          // Messages: a pop-up for each, unless the person is looking at that room right now.
          const fresh = data.messages.filter((m) => !(document.visibilityState === "visible" && pathRef.current === `/rooms/${m.eventId}`));
          if (fresh.length) {
            chime(1);
            setToasts((t) => [...t, ...fresh.map((m) => ({ key: `m${m.id}`, eventId: m.eventId, title: `${m.author ?? "Someone"} · ${m.event}`, body: m.body }))].slice(-4));
            for (const m of fresh) {
              window.setTimeout(() => setToasts((t) => t.filter((x) => x.key !== `m${m.id}`)), 8000);
              desktop(`${m.author ?? "Someone"} in ${m.event}`, m.body, slotPath(`/rooms/${m.eventId}`, slot));
            }
            if (document.visibilityState !== "visible") {
              unread.current += fresh.length;
              document.title = `(${unread.current}) ${base}`;
            }
          }
          latest.current = Math.max(latest.current, data.latest);
          first.current = false;
        }
      } catch { /* try again shortly */ }
      if (alive) timer = setTimeout(look, document.visibilityState === "visible" ? 4000 : 12000);
    };
    void look();
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [slot]);

  const shown = calls.filter((c) => !hidden.has(`${c.eventId}:${c.since}`) && !(path === `/rooms/${c.eventId}`));
  if (!shown.length && !toasts.length && !askAlerts) return null;
  return (
    <div className="alerts" aria-live="polite">
      {askAlerts && (
        <div className="alert ask">
          <b>Get alerts for team calls and messages</b>
          <span>Your browser will ask once. You can change it later in the browser's site settings.</span>
          <div className="alert-actions">
            <button type="button" className="primary" onClick={async () => {
              localStorage.setItem("eventos.alerts.asked", "1");
              setAskAlerts(false);
              try { await Notification.requestPermission(); } catch { /* ignored */ }
            }}>Turn on alerts</button>
            <button type="button" className="ghost" onClick={() => { localStorage.setItem("eventos.alerts.asked", "1"); setAskAlerts(false); }}>Not now</button>
          </div>
        </div>
      )}
      {shown.map((c) => (
        <div key={c.eventId} className="alert call-alert" role="status">
          <span className="ring" aria-hidden />
          <b>{c.people.slice(0, 2).join(" and ")}{c.people.length > 2 ? ` and ${c.people.length - 2} more` : ""} {c.people.length === 1 ? "is" : "are"} on a {c.video ? "video" : "voice"} call</b>
          <span>{c.event}</span>
          <div className="alert-actions">
            <button type="button" className="primary" onClick={() => router.push(slotPath(`/rooms/${c.eventId}?join=voice`, slot))}>Join with voice</button>
            <button type="button" className="ghost" onClick={() => router.push(slotPath(`/rooms/${c.eventId}?join=video`, slot))}>Video</button>
            <button type="button" className="link" onClick={() => setHidden((h) => new Set(h).add(`${c.eventId}:${c.since}`))}>Dismiss</button>
          </div>
        </div>
      ))}
      {toasts.map((t) => (
        <button key={t.key} type="button" className="alert msg-alert" onClick={() => {
          setToasts((all) => all.filter((x) => x.eventId !== t.eventId));
          router.push(slotPath(`/rooms/${t.eventId}#chat`, slot));
        }}>
          <b>{t.title}</b>
          <span>{t.body}</span>
        </button>
      ))}
    </div>
  );
}
