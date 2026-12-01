import { and, asc, desc, eq, gt } from "drizzle-orm";
import { roomMessage, sysUser } from "@/db/schema";
import { roomCaller } from "@/lib/room-api";
import { invoke } from "@/platform/tools";
import "@/tools";

export const dynamic = "force-dynamic";

/** The team chat: messages after the one the page last saw (or the latest hundred), oldest first. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const caller = await roomCaller(id);
  if ("error" in caller) return caller.error;
  const after = Number(new URL(request.url).searchParams.get("after") ?? 0) || 0;
  const cols = { id: roomMessage.id, kind: roomMessage.kind, body: roomMessage.body, at: roomMessage.at, authorId: roomMessage.authorId, author: sysUser.name };
  const rows = after
    ? await caller.db.select(cols).from(roomMessage).leftJoin(sysUser, eq(sysUser.id, roomMessage.authorId))
      .where(and(eq(roomMessage.eventId, id), gt(roomMessage.id, after))).orderBy(asc(roomMessage.id)).limit(200)
    : (await caller.db.select(cols).from(roomMessage).leftJoin(sysUser, eq(sysUser.id, roomMessage.authorId))
      .where(eq(roomMessage.eventId, id)).orderBy(desc(roomMessage.id)).limit(100)).reverse();
  return Response.json({ me: caller.principal.id, messages: rows });
}

/** Write in the chat, through the room.post tool like any other change. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const caller = await roomCaller(id);
  if ("error" in caller) return caller.error;
  const { body } = (await request.json().catch(() => ({}))) as { body?: string };
  const result = await invoke(caller.db, caller.principal, "room.post", { eventId: id, body });
  return Response.json(result, { status: result.status === "ok" ? 200 : 400 });
}
