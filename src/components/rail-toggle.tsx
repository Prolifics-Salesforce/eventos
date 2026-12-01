"use client";

import { useEffect, useState } from "react";

/** Runs before the page is drawn, so a hidden menu never flashes open first. */
export const RAIL_SCRIPT = `try{if(localStorage.getItem("eventos-rail")==="closed")document.documentElement.dataset.rail="closed"}catch(e){}`;

/** Hides the side menu to give the page the whole width, and brings it back. Remembered on this device. */
export function RailToggle() {
  const [closed, setClosed] = useState(false);
  useEffect(() => setClosed(document.documentElement.dataset.rail === "closed"), []);
  const flip = () => {
    const next = !closed;
    if (next) document.documentElement.dataset.rail = "closed";
    else delete document.documentElement.dataset.rail;
    try { localStorage.setItem("eventos-rail", next ? "closed" : "open"); } catch { /* private browsing: lasts for this page only */ }
    setClosed(next);
  };
  return (
    <button type="button" className="theme rail-toggle" onClick={flip} aria-pressed={closed} aria-label={closed ? "Show the menu" : "Hide the menu"} title={closed ? "Show the menu" : "Hide the menu"}>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" /><path d="M7.5 3.500v13" />{closed ? <path d="m11 8 2 2-2 2" /> : <path d="m13 8-2 2 2 2" />}
      </svg>
    </button>
  );
}
