import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { expense, expenseReceipt } from "@/db/schema";
import { currentPrincipal } from "@/lib/session";
import { RECEIPT_TYPES, roomAccess } from "@/tools/rooms";

export const dynamic = "force-dynamic";

/** The bill attached to an expense claim. Only the event's team, and those who manage teams, can open it. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await currentPrincipal();
  if (!me) return new Response("Sign in first", { status: 401 });
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const db = await getDb();
  const [row] = await db.select({ eventId: expense.eventId, r: expenseReceipt }).from(expenseReceipt).innerJoin(expense, eq(expense.id, expenseReceipt.expenseId)).where(eq(expenseReceipt.expenseId, id));
  if (!row || !(await roomAccess(db, me, row.eventId))) return new Response("Not found", { status: 404 });
  // Only the kinds accepted on upload are ever served, and never as a page a browser would run.
  const mime = (RECEIPT_TYPES as readonly string[]).includes(row.r.mime) ? row.r.mime : "application/octet-stream";
  const name = row.r.name.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "bill";
  return new Response(Buffer.from(row.r.data, "base64"), {
    headers: {
      "content-type": mime,
      "content-disposition": `inline; filename="${name}"`,
      "cache-control": "private, max-age=300",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}
