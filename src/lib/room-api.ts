import { getDb } from "@/db/client";
import { roomAccess } from "@/tools/rooms";
import { currentPrincipal } from "./session";

/** For the room's live routes (chat and call): who is asking, if they may enter this event's room. */
export async function roomCaller(eventId: string) {
  const principal = await currentPrincipal();
  if (!principal) return { error: Response.json({ error: "Sign in first" }, { status: 401 }) } as const;
  const db = await getDb();
  if (!/^[0-9a-f-]{36}$/i.test(eventId) || !(await roomAccess(db, principal, eventId))) {
    return { error: Response.json({ error: "Only the team going to this event can open its room" }, { status: 403 }) } as const;
  }
  return { principal, db } as const;
}
