"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

export type RoomTab = { key: string; label: string; count?: number | string; icon: ReactNode };

/**
 * The room's workspace: one tab bar, every panel already on the page, one shown at a time.
 * Switching is instant and does not reload, so a call or a half-written message is never disturbed.
 * The open tab is kept in the address (?tab=), so a reload or a saved form comes back to the same place.
 * Any link with data-tab inside the room (the overview cards, say) switches tab the same way.
 */
export function RoomTabs({ tabs, initial, panels }: { tabs: RoomTab[]; initial: string; panels: Record<string, ReactNode> }) {
  const valid = (k: string | null | undefined) => (k && tabs.some((t) => t.key === k) ? k : tabs[0].key);
  const [tab, setTab] = useState(valid(initial));
  const root = useRef<HTMLDivElement>(null);
  // A form saved on the server comes back with ?tab=…: follow it.
  useEffect(() => setTab(valid(initial)), [initial]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (key: string) => {
    setTab(key);
    const url = new URL(window.location.href);
    if (key === tabs[0].key) url.searchParams.delete("tab");
    else url.searchParams.set("tab", key);
    url.searchParams.delete("ok");
    url.searchParams.delete("notice");
    window.history.replaceState(window.history.state, "", url);
  };

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const link = (e.target as HTMLElement).closest<HTMLElement>("[data-tab]");
      if (!link || !root.current?.parentElement?.contains(link)) return;
      const key = link.dataset.tab!;
      if (!tabs.some((t) => t.key === key)) return;
      e.preventDefault();
      go(key);
      root.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [tabs]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="rx-work" ref={root}>
      <div className="rx-tabs" role="tablist" aria-label="Parts of this room">
        {tabs.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={t.key === tab} className={t.key === tab ? "on" : ""} onClick={() => go(t.key)}>
            {t.icon}<span>{t.label}</span>{t.count ? <small>{t.count}</small> : null}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div key={t.key} role="tabpanel" hidden={t.key !== tab} className="rx-panel">{panels[t.key]}</div>
      ))}
    </div>
  );
}

/**
 * Where the team talks: the call bar and the chat. Beside the workspace on a wide screen;
 * on a phone it is a sheet opened by a round button that shows how many messages are waiting.
 */
export function RoomDock({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [waiting, setWaiting] = useState(0);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const onNew = (e: Event) => {
      const narrow = window.matchMedia("(max-width: 1100px)").matches;
      if (narrow && !openRef.current) setWaiting((n) => n + ((e as CustomEvent<number>).detail || 1));
    };
    window.addEventListener("room:new", onNew);
    return () => window.removeEventListener("room:new", onNew);
  }, []);
  return (
    <>
      <aside className={`rx-dock ${open ? "open" : ""}`} aria-label="Team chat and calls">
        <header className="rx-dock-head">
          <b>{title}</b>
          <button type="button" className="link rx-dock-close" onClick={() => setOpen(false)}>Close</button>
        </header>
        {children}
      </aside>
      <button type="button" className="rx-fab" onClick={() => { setOpen(true); setWaiting(0); }} aria-label="Open the team chat">
        <svg width="22" height="22" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M3.500 5.500a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-3.500 3v-3a2 2 0 0 1-2-2z" /></svg>
        Chat{waiting > 0 && <i>{waiting}</i>}
      </button>
    </>
  );
}

/** Shows the name of a chosen bill beside the "attach" button, since the real file input is hidden. */
export function FilePick({ name, accept, label }: { name: string; accept: string; label: string }) {
  const [file, setFile] = useState("");
  return (
    <label className={`file-pick ${file ? "has" : ""}`}>
      <input type="file" name={name} accept={accept} onChange={(e) => setFile(e.target.files?.[0]?.name ?? "")} />
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m15.500 9.500-5.700 5.700a3.500 3.500 0 0 1-5-5l6.400-6.400a2.300 2.300 0 0 1 3.300 3.300l-6.300 6.300a1.200 1.200 0 0 1-1.700-1.700l5.600-5.600" /></svg>
      <span>{file || label}</span>
    </label>
  );
}
