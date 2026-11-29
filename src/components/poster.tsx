import type { CSSProperties } from "react";

/** A number from 0 to 359 that is always the same for the same event, so each event keeps its own colour. */
export function hueOf(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 360;
}

/** Sets an event's colour on an element, always a Prolifics blue. Add className "hue" to tint the whole page. */
export const hueStyle = (id: string): CSSProperties => ({ ["--hue" as string]: 195 + (hueOf(id) % 40) });

/** The standard Prolifics pictures, used for every event that has no banner of its own. */
export const HOUSE_BANNERS = ["/brand/event-edge.jpg", "/brand/event-ai.jpg", "/brand/event-health.jpg"];

/** The standard picture for one event. Always the same one for the same event. */
export const defaultBanner = (id: string) => HOUSE_BANNERS[hueOf(id) % HOUSE_BANNERS.length];

type PosterEvent = { id: string; name: string; startsAt: Date | null; timezone: string; coverImageUrl: string | null };

/**
 * The picture an event is known by. The organiser's own banner when there is one;
 * otherwise a standard Prolifics picture with the event's name and date set on it,
 * where the logo and the clear space on the left are made for a title.
 */
export function Poster({ event: e, size, children }: { event: PosterEvent; size?: "mini" | "wide"; children?: React.ReactNode }) {
  const own = e.coverImageUrl;
  const date = e.startsAt
    ? new Intl.DateTimeFormat("en-IN", { timeZone: e.timezone, weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(e.startsAt)
    : "Date to be announced";
  return (
    <div className={`poster banner ${size ?? ""} ${own ? "own" : "house"}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={own ?? defaultBanner(e.id)} alt="" />
      {!own && size !== "mini" && (
        <div className="cap" aria-hidden="true">
          <span className="kicker">Event</span>
          <span className="t">{e.name}</span>
          <span className="on-date">{date}</span>
        </div>
      )}
      {children}
    </div>
  );
}
