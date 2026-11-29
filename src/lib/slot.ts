/**
 * Several team sign-ins in one browser, one per tab.
 *
 * A browser shares its cookies across every tab, so a single sign-in cookie
 * means a second person signing in replaces the first everywhere. Instead each
 * tab works in a numbered slot, carried in its address the way /u/1 is in
 * Gmail: slot 0 is the plain address (/today), slot 2 is /t/2/today. Each slot
 * keeps its own sign-in cookie, so admin in one tab, desk in another and an
 * organiser in a third all stay signed in side by side.
 *
 * This file is plain functions, safe in the browser and on the server.
 */
export const MAX_SLOT = 8;
/** Set by the proxy on every request from the address; anything a browser sends under this name is overwritten. */
export const SLOT_HEADER = "x-eventos-slot";

export const sessionCookieName = (slot: number) => (slot === 0 ? "eventos_session" : `eventos_session_${slot}`);
export const slotPrefix = (slot: number) => (slot === 0 ? "" : `/t/${slot}`);

/** The slot a header value names, or 0 for anything that is not a slot number. */
export function slotFromHeader(value: string | null | undefined): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= MAX_SLOT ? n : 0;
}

/** Splits /t/3/events/x into slot 3 and /events/x. Null for an address outside any numbered slot. */
export function parseSlotPath(pathname: string): { slot: number; rest: string } | null {
  const m = pathname.match(/^\/t\/([1-9])(\/.*)?$/);
  if (!m) return null;
  const slot = Number(m[1]);
  return slot <= MAX_SLOT ? { slot, rest: m[2] || "/" } : null;
}

/** Pages anyone can open, signed in or not. They are the same in every slot, so they are never put in one. */
const SHARED = /^\/(e\/|banners\/|brand\/|my(\/|\?|#|$)|u\/|api\/|reset(\/|\?|#|$)|_next\/)/;

/** The address to use for an in-app path from a tab in `slot`. Leaves full URLs, shared pages and slotted paths alone. */
export function slotPath(path: string, slot: number): string {
  if (!slot || !path.startsWith("/") || path.startsWith("//") || SHARED.test(path) || parseSlotPath(path.split(/[?#]/)[0])) return path;
  return path === "/" ? slotPrefix(slot) : `${slotPrefix(slot)}${path}`;
}

/** The in-app path behind a browser address, without its slot. */
export const unslotted = (pathname: string) => parseSlotPath(pathname)?.rest ?? pathname;
