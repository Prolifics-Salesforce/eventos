import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { MAX_SLOT, sessionCookieName, SLOT_HEADER, slotFromHeader, slotPath } from "./slot";

/** The slot this request was made in, as the proxy read it from the address. */
export const currentSlot = cache(async (): Promise<number> => slotFromHeader((await headers()).get(SLOT_HEADER)));

/** An in-app path for this tab: /t/2/events from a tab in slot 2, /events from slot 0. */
export const here = async (path: string) => slotPath(path, await currentSlot());

/** `redirect`, kept inside this tab's slot. */
export async function go(path: string): Promise<never> {
  redirect(await here(path));
}

/** The first slot with nobody signed in, for "use another account in a new tab". Null when all are taken. */
export async function freeSlot(): Promise<number | null> {
  const jar = await cookies();
  for (let s = 1; s <= MAX_SLOT; s++) if (!jar.get(sessionCookieName(s))) return s;
  return null;
}
