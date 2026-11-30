/**
 * What the HubSpot sync writes. The sync itself (platform/hubspot.ts) talks to HubSpot; every change it makes
 * here goes through these tools, as the HubSpot service account, so each one is checked and audited.
 */
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { event } from "@/db/schema";
import { DEFAULT_TIMEZONE } from "@/lib/when";
import { nextNumber } from "@/platform/numbers";
import { defineTool, ToolError } from "@/platform/tools";
import type { Db } from "@/db/client";

const iso = z.iso.datetime({ offset: true });
const fields = z.object({
  name: z.string().trim().min(2).max(120).nullable(),
  slug: z.string().trim().max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).nullable(),
  venue: z.string().max(200).nullable(),
  description: z.string().max(10000).nullable(),
  startsAt: iso.nullable(), endsAt: iso.nullable(),
  coverImageUrl: z.string().max(500).nullable(),
  status: z.enum(["live", "closed"]).nullable(),
});

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
/** The slug asked for if it is free, otherwise one made unique with the event's number. */
async function freeSlug(db: Db, wanted: string, number: string, eventId?: string): Promise<string> {
  const base = wanted.length >= 3 ? wanted : `event-${number.slice(-4)}`;
  const [taken] = await db.select({ id: event.id }).from(event).where(eventId ? and(eq(event.slug, base), ne(event.id, eventId)) : eq(event.slug, base));
  return taken ? `${base.slice(0, 54)}-${number.slice(-4)}` : base;
}
const toDate = (s: string | null) => (s ? new Date(s) : null);

export const hubspotRecord = defineTool({
  name: "hubspot.record",
  description: "Note an event's place in the HubSpot table: its row, when it was last in step, and whether its row was removed in HubSpot (unlisted). Changes nothing guests see.",
  permission: "integration.sync",
  risk: "write",
  input: z.object({ eventId: z.uuid(), rowId: z.string().max(40).nullable().optional(), syncedAt: iso.nullable().optional(), unlisted: z.boolean().optional() }),
  async handler(ctx, { eventId, rowId, syncedAt, unlisted }) {
    const [row] = await ctx.db.update(event).set({
      ...(rowId !== undefined ? { hubspotRowId: rowId } : {}),
      ...(syncedAt !== undefined ? { hubspotSyncedAt: toDate(syncedAt) } : {}),
      ...(unlisted !== undefined ? { unlistedAt: unlisted ? new Date() : null } : {}),
    }).where(eq(event.id, eventId)).returning({ id: event.id, number: event.number });
    if (!row) throw new ToolError("not_found", "No such event");
    if (unlisted) await ctx.emit("event.unlisted", { eventId });
    return row;
  },
});

export const hubspotImportRow = defineTool({
  name: "hubspot.import_row",
  description: "Create a live event from a row someone added to the HubSpot table.",
  permission: "integration.sync",
  risk: "write",
  input: z.object({ rowId: z.string().max(40), rowUpdatedAt: iso, fields }),
  async handler(ctx, { rowId, rowUpdatedAt, fields: f }) {
    if (!f.name) throw new ToolError("no_name", "The row has no name");
    const number = await nextNumber(ctx.db, "EVT");
    const at = new Date(rowUpdatedAt);
    const [row] = await ctx.db.insert(event).values({
      number, name: f.name, kind: "field", status: f.status ?? "live", origin: "hubspot", timezone: DEFAULT_TIMEZONE,
      slug: await freeSlug(ctx.db, f.slug ?? slugify(f.name), number),
      venue: f.venue, description: f.description, startsAt: toDate(f.startsAt), endsAt: toDate(f.endsAt), coverImageUrl: f.coverImageUrl,
      hubspotRowId: rowId, hubspotSyncedAt: at, createdAt: at, updatedAt: at,
      createdBy: ctx.principal.id, updatedBy: ctx.principal.id,
    }).returning({ id: event.id, number: event.number, slug: event.slug });
    await ctx.emit("event.created", { eventId: row.id, kind: "field", origin: "hubspot" });
    return row;
  },
});

export const hubspotApplyRow = defineTool({
  name: "hubspot.apply_row",
  description: "Update an event from its row in the HubSpot table, after someone changed the row there.",
  permission: "integration.sync",
  risk: "write",
  input: z.object({ eventId: z.uuid(), rowUpdatedAt: iso, fields }),
  async handler(ctx, { eventId, rowUpdatedAt, fields: f }) {
    const [now] = await ctx.db.select().from(event).where(eq(event.id, eventId));
    if (!now) throw new ToolError("not_found", "No such event");
    const at = new Date(rowUpdatedAt);
    const changes: Partial<typeof event.$inferInsert> = {
      venue: f.venue, description: f.description, startsAt: toDate(f.startsAt), endsAt: toDate(f.endsAt), coverImageUrl: f.coverImageUrl,
    };
    if (f.name) changes.name = f.name;
    if (f.slug && f.slug !== now.slug) changes.slug = await freeSlug(ctx.db, f.slug, now.number, eventId);
    // Only between live and closed: HubSpot cannot reopen a cancelled or archived event.
    if (f.status && (now.status === "live" || now.status === "closed")) changes.status = f.status;
    if (changes.startsAt && changes.endsAt && changes.endsAt.getTime() <= changes.startsAt.getTime()) changes.endsAt = null;
    // The change happened in HubSpot at the row's time; stamping it so keeps the two sides comparable.
    await ctx.db.update(event).set({ ...changes, hubspotSyncedAt: at, updatedAt: at, unlistedAt: null, updatedBy: ctx.principal.id }).where(eq(event.id, eventId));
    await ctx.emit("event.updated", { eventId, via: "hubspot" });
    if (changes.status && changes.status !== now.status) await ctx.emit("event.status_changed", { eventId, status: changes.status, via: "hubspot" });
    return { id: eventId, number: now.number, changed: Object.keys(changes) };
  },
});

export const hubspotSyncReport = defineTool({
  name: "hubspot.sync_report",
  description: "Record one sync with the HubSpot table in Activity: what it created, updated, sent, removed and unlisted, or why it failed.",
  permission: "integration.sync",
  risk: "read",
  input: z.object({
    trigger: z.enum(["list", "button", "cron"]),
    created: z.number().int(), updated: z.number().int(), pushed: z.number().int(), removed: z.number().int(), unlisted: z.number().int(), ignored: z.number().int(),
    error: z.string().max(500).optional(),
  }),
  async handler(_ctx, input) {
    return input;
  },
});
