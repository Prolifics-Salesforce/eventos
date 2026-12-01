/**
 * Signalling for the room's group call. Browsers send sound and video to each other directly (WebRTC, a full
 * mesh, which suits a team of a few people); this route only passes the short messages they need to find each
 * other, and keeps the list of who is in the call. These are transport, not business records, so they are
 * written here rather than through a tool and never reach the audit ledger. Joining and leaving are noted in the chat.
 */
import { and, asc, eq, inArray, lt, ne } from "drizzle-orm";
import { z } from "zod";
import { callPeer, callSignal, roomMessage, sysUser } from "@/db/schema";
import { roomCaller } from "@/lib/room-api";

export const dynamic = "force-dynamic";

/** A tab that has not checked in for this long has gone, whether or not it said goodbye. */
const GONE_AFTER_MS = 20_000;
const peerId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("join"), peer: peerId, video: z.boolean().optional() }),
  z.object({ action: z.literal("leave"), peer: peerId }),
  z.object({
    action: z.literal("signal"), peer: peerId, to: peerId,
    kind: z.enum(["offer", "answer", "candidate"]),
    data: z.unknown().refine((d) => JSON.stringify(d ?? null).length <= 30_000, "Too large"),
  }),
]);

/** Who is in the call; and, for a tab in it, the signals waiting for it (each is read once). */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const caller = await roomCaller(id);
  if ("error" in caller) return caller.error;
  const { db, principal } = caller;
  const peer = new URL(request.url).searchParams.get("peer");
  const now = new Date();
  const stale = await db.delete(callPeer).where(and(eq(callPeer.eventId, id), lt(callPeer.seenAt, new Date(now.getTime() - GONE_AFTER_MS)))).returning({ peerId: callPeer.peerId });
  if (stale.length) await db.delete(callSignal).where(inArray(callSignal.toPeer, stale.map((s) => s.peerId)));
  if (stale.length) {
    // Everyone dropped without leaving (closed laptops, lost signal): close the call in the chat too.
    const [still] = await db.select({ peerId: callPeer.peerId }).from(callPeer).where(eq(callPeer.eventId, id)).limit(1);
    if (!still) await db.insert(roomMessage).values({ eventId: id, kind: "call", body: JSON.stringify({ e: "end", name: null }) });
  }
  let signals: { id: number; from: string; kind: string; data: unknown }[] = [];
  let joined = false;
  if (peer && peerId.safeParse(peer).success) {
    const touched = await db.update(callPeer).set({ seenAt: now })
      .where(and(eq(callPeer.peerId, peer), eq(callPeer.userId, principal.id), eq(callPeer.eventId, id))).returning({ peerId: callPeer.peerId });
    joined = touched.length === 1;
    if (joined) {
      signals = await db.select({ id: callSignal.id, from: callSignal.fromPeer, kind: callSignal.kind, data: callSignal.data })
        .from(callSignal).where(eq(callSignal.toPeer, peer)).orderBy(asc(callSignal.id)).limit(200);
      if (signals.length) await db.delete(callSignal).where(inArray(callSignal.id, signals.map((s) => s.id)));
    }
  }
  const peers = await db.select({ peer: callPeer.peerId, userId: callPeer.userId, name: sysUser.name, since: callPeer.joinedAt, video: callPeer.video })
    .from(callPeer).leftJoin(sysUser, eq(sysUser.id, callPeer.userId))
    .where(and(eq(callPeer.eventId, id), peer ? ne(callPeer.peerId, peer) : undefined)).orderBy(asc(callPeer.joinedAt));
  return Response.json({ joined, peers, signals, iceServers: iceServers() });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const caller = await roomCaller(id);
  if ("error" in caller) return caller.error;
  const { db, principal } = caller;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Bad request" }, { status: 400 });
  const msg = parsed.data;
  if (msg.action === "join") {
    const others = await db.select({ userId: callPeer.userId }).from(callPeer).where(eq(callPeer.eventId, id));
    await db.insert(callPeer).values({ peerId: msg.peer, eventId: id, userId: principal.id, video: !!msg.video }).onConflictDoUpdate({ target: callPeer.peerId, set: { seenAt: new Date() } });
    if (!others.some((o) => o.userId === principal.id)) {
      await db.insert(roomMessage).values({ eventId: id, kind: "call", authorId: principal.id, body: JSON.stringify({ e: others.length ? "join" : "start", name: principal.name, video: !!msg.video }) });
    }
    return Response.json({ ok: true });
  }
  const [mine] = await db.select({ peerId: callPeer.peerId }).from(callPeer).where(and(eq(callPeer.peerId, msg.peer), eq(callPeer.userId, principal.id), eq(callPeer.eventId, id)));
  if (!mine) return Response.json({ error: "Not in the call" }, { status: 409 });
  if (msg.action === "leave") {
    await db.delete(callPeer).where(eq(callPeer.peerId, msg.peer));
    await db.delete(callSignal).where(eq(callSignal.toPeer, msg.peer));
    const left = await db.select({ userId: callPeer.userId }).from(callPeer).where(eq(callPeer.eventId, id));
    if (!left.some((o) => o.userId === principal.id)) {
      await db.insert(roomMessage).values({ eventId: id, kind: "call", authorId: principal.id, body: JSON.stringify({ e: left.length ? "leave" : "end", name: principal.name }) });
    }
    return Response.json({ ok: true });
  }
  const [target] = await db.select({ peerId: callPeer.peerId }).from(callPeer).where(and(eq(callPeer.peerId, msg.to), eq(callPeer.eventId, id)));
  if (!target) return Response.json({ error: "That person has left the call" }, { status: 409 });
  await db.insert(callSignal).values({ eventId: id, fromPeer: msg.peer, toPeer: msg.to, kind: msg.kind, data: msg.data ?? null });
  return Response.json({ ok: true });
}

/** Public STUN for most networks; a TURN relay, when one is configured, for networks that block direct connections. */
function iceServers() {
  const servers: { urls: string | string[]; username?: string; credential?: string }[] = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  if (process.env.TURN_URL) servers.push({ urls: process.env.TURN_URL.split(",").map((s) => s.trim()), username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
  return servers;
}
