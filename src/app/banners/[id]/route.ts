import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { eventBanner } from "@/db/schema";

/** An event's uploaded banner. Public, like the event page it appears on. The address carries a version, so it is cached for good. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const [row] = await (await getDb()).select().from(eventBanner).where(eq(eventBanner.eventId, id));
  if (!row) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(Buffer.from(row.data, "base64")), {
    headers: { "content-type": row.mime, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" },
  });
}
