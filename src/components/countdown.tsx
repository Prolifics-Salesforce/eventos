"use client";

import { useEffect, useState } from "react";

/** A clock that counts down to a moment, second by second: days, hours, minutes, seconds. */
export function Countdown({ to }: { to: string }) {
  const target = new Date(to).getTime();
  // Drawn the same on the server and at first paint; the ticking starts once the page is live in the browser.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, target - (now ?? target));
  const parts: [number, string][] = [
    [Math.floor(left / 86_400_000), "days"],
    [Math.floor((left % 86_400_000) / 3_600_000), "hours"],
    [Math.floor((left % 3_600_000) / 60_000), "min"],
    [Math.floor((left % 60_000) / 1000), "sec"],
  ];
  return (
    <div className="pv-clock" role="timer" aria-label="Time until the event starts">
      {parts.map(([n, label]) => <span key={label}><b>{now == null ? "––" : String(n).padStart(2, "0")}</b><small>{label}</small></span>)}
    </div>
  );
}
