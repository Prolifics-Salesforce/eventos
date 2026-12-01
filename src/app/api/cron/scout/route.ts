import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/db/client";
import { maybeRunScoutToday } from "@/agents/scout";
import { wire } from "@/platform/wiring";

export const dynamic = "force-dynamic";
/** A research pass searches the web many times and can take a few minutes. */
export const maxDuration = 300;

/** The Scout agent's daily pass. Called once a day by Vercel Cron, with the same secret as the tick. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ error: "CRON_SECRET is not set" }, { status: 503 });
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return Response.json({ error: "unauthorized" }, { status: 401 });
  await wire();
  const run = await maybeRunScoutToday(await getDb());
  return Response.json(run ?? { skipped: true });
}
