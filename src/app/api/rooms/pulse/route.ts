/**
 * What is happening in the rooms of the person asking, for the alerts every console page shows:
 * calls going on now (that they are not in) and chat messages from others since the last one they saw.
 * Their rooms are those of the teams they are on, and those of the events they added themselves.
 */
import { and, asc, desc, eq, gt, gte, inArray, ne, or } from "drizzle-orm";
import { getDb } from "@/db/client";
import { callPeer, event, eventMember, roomMessage, sysUser } from "@/db/schema";
import { currentPrincipal } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const me = await currentPrincipal();
  if (!me) return Response.json({ error: "Sign in first" }, { status: 401 });
  if (!me.permissions.has("team.join") && !me.permissions.has("team.manage")) return Response.json({ latest: 0, calls: [], messages: [] });
  const db = await getDb();
  const after = Number(new URL(request.url).searchParams.get("after") ?? 0) || 0;
  const member = await db.select({ id: eventMember.eventId }).from(eventMember).where(eq(eventMember.userId, me.id));
  const own = me.permissions.has("team.manage")
    ? await db.select({ id: event.id }).from(event).where(and(eq(event.createdBy, me.id), or(eq(event.origin, "outside"), inArray(event.id, db.select({ id: eventMember.eventId }).from(eventMember)))))
    : [];
  const rooms = [...new Set([...member, ...own].map((r) => r.id))];
  if (!rooms.length) return Response.json({ latest: 0, calls: [], messages: [] });

  const fresh = new Date(Date.now() - 20_000);
  const [peers, names, [top]] = await Promise.all([
    db.select({ eventId: callPeer.eventId, userId: callPeer.userId, video: callPeer.video, since: callPeer.joinedAt, name: sysUser.name })
      .from(callPeer).leftJoin(sysUser, eq(sysUser.id, callPeer.userId))
      .where(and(inArray(callPeer.eventId, rooms), gte(callPeer.seenAt, fresh))).orderBy(asc(callPeer.joinedAt)),
    db.select({ id: event.id, name: event.name }).from(event).where(inArray(event.id, rooms)),
    db.select({ id: roomMessage.id }).from(roomMessage).where(inArray(roomMessage.eventId, rooms)).orderBy(desc(roomMessage.id)).limit(1),
  ]);
  const nameOf = (id: string) => names.find((n) => n.id === id)?.name ?? "A team room";
  // A call shows to everyone in the room except those already in it.
  const calls = [...new Set(peers.map((p) => p.eventId))]
    .filter((id) => !peers.some((p) => p.eventId === id && p.userId === me.id))
    .map((id) => {
      const inCall = peers.filter((p) => p.eventId === id);
      return { eventId: id, event: nameOf(id), people: [...new Set(inCall.map((p) => p.name ?? "Someone"))], video: inCall.some((p) => p.video), since: inCall[0].since };
    });
  // On the first look there is no backlog to announce: only what arrives from now on.
  const messages = after
    ? (await db.select({ id: roomMessage.id, eventId: roomMessage.eventId, body: roomMessage.body, at: roomMessage.at, author: sysUser.name })
      .from(roomMessage).leftJoin(sysUser, eq(sysUser.id, roomMessage.authorId))
      .where(and(inArray(roomMessage.eventId, rooms), gt(roomMessage.id, after), eq(roomMessage.kind, "text"), ne(roomMessage.authorId, me.id)))
      .orderBy(asc(roomMessage.id)).limit(10)).map((m) => ({ ...m, event: nameOf(m.eventId), body: m.body.slice(0, 200) }))
    : [];
  return Response.json({ latest: top?.id ?? 0, calls, messages });
}
