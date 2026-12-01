/**
 * Two-way sync between events and the HubSpot HubDB table "Happenings", which the Prolifics website reads.
 *
 * Push: a live or closed event is written to its row and the table is published; an event that is no longer
 * public loses its row. Pull: rows created in HubSpot become live events, rows changed in HubSpot update their
 * event, and an event whose row was removed in HubSpot is unlisted (its guests and leads stay).
 *
 * Loop and conflict rules: after every push or pull the row's updatedAt is stored in hubspotSyncedAt.
 * A row not newer than that is skipped. When both sides changed, the newer change wins.
 *
 * Every database change goes through a tool, called as the HubSpot service account, so it is permissioned and
 * appears in Activity. HubSpot is never called inside a request that saves an event, so a failed sync can never
 * block a save: pushes run after the save commits, and failures are kept for admins to see.
 *
 * Column names are read from the table's own schema at run time, matched on each column's name or label.
 */
import { eq, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "@/db/client";
import { event, sysProperty } from "@/db/schema";
import { defaultBanner } from "@/components/poster";
import { DEFAULT_TIMEZONE, zonedToIso } from "@/lib/when";
import { acquireLease, releaseLease } from "./limits";
import { servicePrincipal } from "./seed";
import { invoke } from "./tools";

const API = "https://api.hubapi.com";
export const hubspotTableId = () => process.env.HUBSPOT_TABLE_ID || "608654438";
export const hubspotEnabled = () => Boolean(process.env.HUBSPOT_SERVICE_KEY);
const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");

export class HubSpotError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

let fetcher: typeof fetch = (input, init) => fetch(input, init);
/** Tests replace HubSpot with a stand-in. */
export function setHubSpotFetch(f: typeof fetch): void {
  fetcher = f;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const key = process.env.HUBSPOT_SERVICE_KEY;
  if (!key) throw new HubSpotError(0, "HUBSPOT_SERVICE_KEY is not set");
  for (let attempt = 1; ; attempt++) {
    const res = await fetcher(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    // Over the rate limit, or a hiccup at HubSpot: one more try after a pause.
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      await new Promise((r) => setTimeout(r, 1_200));
      continue;
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (!res.ok) {
      let message = text;
      try {
        message = (JSON.parse(text) as { message?: string }).message ?? text;
      } catch { /* not JSON */ }
      throw new HubSpotError(res.status, `HubSpot ${method} ${path.split("?")[0]} failed (${res.status}): ${String(message).slice(0, 300)}`);
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }
}

// ───────────────────────────── the table's schema

type Option = { id: string | number; name: string; label?: string };
export type Column = { id: string | number; name: string; label: string; type: string; options?: Option[] };
type Table = { id: string | number; name: string; label?: string; useForPages?: boolean; columns: Column[] };
export type Row = { id: string; createdAt?: string | number; updatedAt: string | number; values: Record<string, unknown>; path?: string | null; name?: string | null };

/** What each part of an event is called in the table. Matched on a column's name or its label, ignoring case and spaces. */
const ROLES = {
  id: ["prolifics_events_id"],
  name: ["name"],
  slug: ["slug"],
  location: ["location"],
  summary: ["summary"],
  body: ["body"],
  start: ["start date", "start_date"],
  end: ["end date", "end_date"],
  image: ["image"],
  registration: ["registration_url"],
  status: ["status"],
  type: ["type"],
} as const;
type Role = keyof typeof ROLES;
export type Schema = { table: Table; col: Partial<Record<Role, Column>> };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export function resolveColumns(table: Table): Schema {
  const col: Partial<Record<Role, Column>> = {};
  for (const role of Object.keys(ROLES) as Role[]) {
    const wanted = ROLES[role].map(norm);
    col[role] = table.columns.find((c) => wanted.includes(norm(c.name))) ?? table.columns.find((c) => wanted.includes(norm(c.label ?? "")));
  }
  return { table, col };
}

export async function readSchema(): Promise<Schema> {
  const schema = resolveColumns(await call<Table>("GET", `/cms/v3/hubdb/tables/${hubspotTableId()}`));
  if (!schema.col.id) throw new HubSpotError(0, `The HubSpot table has no prolifics_events_id column. Columns found: ${schema.table.columns.map((c) => c.name).join(", ")}`);
  return schema;
}

/** All draft rows, page by page. */
export async function readRows(): Promise<Row[]> {
  const rows: Row[] = [];
  let after: string | undefined;
  let offset: number | undefined;
  for (let page = 0; page < 50; page++) {
    const q = new URLSearchParams({ limit: "1000" });
    if (after) q.set("after", after);
    if (offset !== undefined) q.set("offset", String(offset));
    const res = await call<{ results: Row[]; paging?: { next?: { after?: string; offset?: number } } }>("GET", `/cms/v3/hubdb/tables/${hubspotTableId()}/rows/draft?${q}`);
    rows.push(...(res.results ?? []));
    const next = res.paging?.next;
    if (!next || (!next.after && next.offset === undefined) || !res.results?.length) break;
    after = next.after;
    offset = next.offset;
  }
  return rows;
}

const createRow = (body: RowBody) => call<Row>("POST", `/cms/v3/hubdb/tables/${hubspotTableId()}/rows`, body);
const updateRow = (id: string, body: RowBody) => call<Row>("PATCH", `/cms/v3/hubdb/tables/${hubspotTableId()}/rows/${id}/draft`, body);
async function deleteRow(id: string): Promise<void> {
  try {
    await call("DELETE", `/cms/v3/hubdb/tables/${hubspotTableId()}/rows/${id}/draft`);
  } catch (error) {
    if (!(error instanceof HubSpotError && error.status === 404)) throw error;
  }
}
/** Makes the draft table the published one, which the website reads. */
export const publishTable = () => call("POST", `/cms/v3/hubdb/tables/${hubspotTableId()}/draft/publish`);

// ───────────────────────────── values, both ways

type EventRow = typeof event.$inferSelect;
type RowBody = { values: Record<string, unknown>; name?: string; path?: string };

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const textToHtml = (s: string) => s.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("");
const htmlToText = (s: string) =>
  s.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|h[1-6]|li)>/gi, "\n\n").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n").trim();

/** The first two sentences: the summary on the website's list of events. */
export function firstSentences(text: string | null, n = 2): string | null {
  if (!text) return null;
  const flat = text.replace(/\s+/g, " ").trim();
  const parts = flat.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [flat];
  return parts.slice(0, n).join("").trim() || null;
}

/** A calendar date in a time zone, as HubSpot stores a DATE column: midnight UTC of that date. */
function dateOnlyMs(d: Date, timeZone: string): number {
  const [y, m, day] = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d).split("-").map(Number);
  return Date.UTC(y, m - 1, day);
}

function encode(col: Column, value: string | Date | null, timeZone: string): unknown {
  if (value === null || value === "") return null;
  switch (col.type) {
    case "DATE": return dateOnlyMs(value as Date, timeZone);
    case "DATETIME": return (value as Date).getTime();
    case "IMAGE": return { url: String(value), type: "image" };
    case "RICHTEXT": return textToHtml(String(value));
    case "NUMBER": return Number(value);
    case "SELECT": {
      const want = norm(String(value));
      const option = col.options?.find((o) => norm(o.name) === want || norm(o.label ?? "") === want);
      return option ? { id: String(option.id), name: option.name, type: "option" } : undefined;
    }
    default: return String(value);
  }
}

function decode(col: Column | undefined, raw: unknown): string | Date | null {
  if (!col || raw === null || raw === undefined || raw === "") return null;
  switch (col.type) {
    case "DATE":
    case "DATETIME": {
      const d = typeof raw === "number" || /^\d+$/.test(String(raw)) ? new Date(Number(raw)) : new Date(String(raw));
      return Number.isNaN(d.getTime()) ? null : d;
    }
    case "IMAGE": return (raw as { url?: string }).url ?? null;
    case "SELECT": return (raw as { name?: string; label?: string }).name ?? (raw as { label?: string }).label ?? null;
    case "RICHTEXT": return htmlToText(String(raw)) || null;
    default: return String(raw).trim() || null;
  }
}

const absolute = (url: string) => (url.startsWith("/") ? `${appUrl()}${url}` : url);

/** The row for an event. Columns the table does not have are left out. */
export function rowFromEvent(e: EventRow, schema: Schema): RowBody {
  const online = !e.venue && Boolean(e.onlineUrl);
  const tz = e.timezone || DEFAULT_TIMEZONE;
  const values: Record<string, unknown> = {};
  const set = (role: Role, value: string | Date | null) => {
    const col = schema.col[role];
    if (!col) return;
    const v = encode(col, value, tz);
    if (v !== undefined) values[col.name] = v;
  };
  set("id", e.number);
  set("name", e.name);
  set("slug", e.slug);
  set("location", e.venue ?? (e.onlineUrl ? "Online" : null));
  set("summary", firstSentences(e.description));
  set("body", e.description);
  set("start", e.startsAt);
  set("end", e.endsAt);
  set("image", absolute(e.coverImageUrl ?? defaultBanner(e.id)));
  set("registration", `${appUrl()}/e/${e.slug}`);
  set("status", e.status === "closed" ? "Closed" : "Upcoming");
  set("type", online ? "Webinar" : "Event");
  const body: RowBody = { values };
  // A table used for dynamic pages keeps its own page title and address on the row itself.
  if (!schema.col.name || schema.table.useForPages) body.name = e.name;
  if (!schema.col.slug || schema.table.useForPages) body.path = e.slug;
  return body;
}

export type RowFields = {
  name: string | null; slug: string | null; venue: string | null; description: string | null;
  startsAt: string | null; endsAt: string | null; coverImageUrl: string | null; status: "live" | "closed" | null;
};

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

/** What a row says about its event, in the event's own terms. A date-only column keeps the event's time of day. */
export function fieldsFromRow(row: Row, schema: Schema, current?: Pick<EventRow, "startsAt" | "endsAt" | "timezone" | "coverImageUrl">): RowFields {
  const v = (role: Role) => decode(schema.col[role], row.values?.[schema.col[role]?.name ?? ""]);
  const text = (role: Role) => (v(role) as string | null) ?? null;
  const name = (text("name") ?? row.name ?? "").trim().slice(0, 120) || null;
  const rawSlug = text("slug") ?? row.path ?? "";
  const slug = rawSlug && SLUG.test(rawSlug) && rawSlug.length >= 3 ? rawSlug.slice(0, 60) : rawSlug ? slugify(rawSlug) || null : null;
  const location = text("location");
  const tz = current?.timezone || DEFAULT_TIMEZONE;
  const when = (role: "start" | "end", fallbackHour: string, keep: Date | null | undefined): string | null => {
    const d = v(role) as Date | null;
    if (!d) return null;
    if (schema.col[role]?.type !== "DATE") return d.toISOString();
    const day = d.toISOString().slice(0, 10);
    // Same calendar day as now: keep the event's own time. Otherwise a sensible time of day on the new date.
    if (keep && new Date(dateOnlyMs(keep, tz)).toISOString().slice(0, 10) === day) return keep.toISOString();
    return zonedToIso(`${day}T${fallbackHour}`, tz);
  };
  const image = text("image");
  const ours = image && current?.coverImageUrl && absolute(current.coverImageUrl) === image;
  const status = text("status");
  return {
    name,
    slug: slug && slug.length >= 3 ? slug : null,
    venue: location && norm(location) !== "online" ? location.slice(0, 200) : null,
    description: (text("body") ?? text("summary"))?.slice(0, 10000) ?? null,
    startsAt: when("start", "09:00", current?.startsAt),
    endsAt: when("end", "18:00", current?.endsAt),
    // Our own banner or house picture comes back as an absolute address: keep the event's value as it is.
    coverImageUrl: ours ? current!.coverImageUrl : image && image.startsWith("https://") && !image.startsWith(`${appUrl()}/brand/`) ? image.slice(0, 500) : current?.coverImageUrl ?? null,
    status: status ? (norm(status) === "closed" ? "closed" : "live") : null,
  };
}

const toDate = (v: string | number | undefined | null) => (v === undefined || v === null ? new Date(0) : new Date(typeof v === "number" || /^\d+$/.test(String(v)) ? Number(v) : String(v)));
const later = (a: Date, b: Date) => (a.getTime() >= b.getTime() ? a : b);

// ───────────────────────────── failures admins can see

const ERROR_KEY = "hubspot:last_error";
const LAST_KEY = "hubspot:last_sync";

export type HubSpotStatus = { lastError: { at: string; message: string } | null; lastSync: string | null };
export async function hubspotStatus(db: Db): Promise<HubSpotStatus> {
  const rows = await db.select().from(sysProperty).where(inArray(sysProperty.key, [ERROR_KEY, LAST_KEY]));
  const get = (k: string) => rows.find((r) => r.key === k)?.value ?? null;
  const err = get(ERROR_KEY);
  return { lastError: err ? (JSON.parse(err) as { at: string; message: string }) : null, lastSync: get(LAST_KEY) };
}

async function setProperty(db: Db, key: string, value: string | null): Promise<void> {
  if (value === null) await db.delete(sysProperty).where(eq(sysProperty.key, key));
  else await db.insert(sysProperty).values({ key, value }).onConflictDoUpdate({ target: sysProperty.key, set: { value } });
}

async function noteFailure(db: Db, message: string): Promise<void> {
  await setProperty(db, ERROR_KEY, JSON.stringify({ at: new Date().toISOString(), message: message.slice(0, 500) }));
}

// ───────────────────────────── push

/** Outside events are the team's own notes about someone else's event, never put on the website. */
const isListed = (e: EventRow) => (e.status === "live" || e.status === "closed") && !e.unlistedAt && e.origin !== "outside";

async function record(db: Db, eventId: string, change: { rowId?: string | null; syncedAt?: Date | null; unlisted?: boolean }): Promise<void> {
  const hubspot = await servicePrincipal(db, "HubSpot");
  const result = await invoke(db, hubspot, "hubspot.record", {
    eventId,
    ...(change.rowId !== undefined ? { rowId: change.rowId } : {}),
    ...(change.syncedAt !== undefined ? { syncedAt: change.syncedAt ? change.syncedAt.toISOString() : null } : {}),
    ...(change.unlisted !== undefined ? { unlisted: change.unlisted } : {}),
  });
  if (result.status !== "ok") throw new Error(`Could not record the sync for an event: ${JSON.stringify(result)}`);
}

/** Write one event to HubSpot, or take its row away. Does not publish: the caller publishes once. */
async function pushOne(db: Db, e: EventRow, schema: Schema | null): Promise<{ outcome: "pushed" | "removed" | "nothing"; schema: Schema | null }> {
  if (!isListed(e)) {
    if (e.hubspotRowId && !e.unlistedAt) {
      await deleteRow(e.hubspotRowId);
      await record(db, e.id, { rowId: null, syncedAt: null });
      return { outcome: "removed", schema };
    }
    return { outcome: "nothing", schema };
  }
  const s = schema ?? (await readSchema());
  const body = rowFromEvent(e, s);
  let row: Row | undefined;
  if (e.hubspotRowId) {
    try {
      row = await updateRow(e.hubspotRowId, body);
    } catch (error) {
      if (!(error instanceof HubSpotError && error.status === 404)) throw error;
    }
  }
  row ??= await createRow(body);
  await record(db, e.id, { rowId: String(row.id), syncedAt: later(toDate(row.updatedAt), e.updatedAt) });
  return { outcome: "pushed", schema: s };
}

/**
 * After an event is saved: bring its row up to date and publish. Never throws, so a failure cannot undo
 * or block the save; it is kept for admins to see and retried by the next sync.
 */
export async function pushEvent(db: Db, eventId: string): Promise<void> {
  if (!hubspotEnabled()) return;
  try {
    const [e] = await db.select().from(event).where(eq(event.id, eventId));
    if (!e) return;
    const { outcome } = await pushOne(db, e, null);
    if (outcome !== "nothing") await publishTable();
  } catch (error) {
    await noteFailure(db, `Sending ${eventId} to HubSpot: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** An event was deleted here: take its row out of the website. Never throws. */
export async function removeRow(db: Db, rowId: string): Promise<void> {
  if (!hubspotEnabled()) return;
  try {
    await deleteRow(rowId);
    await publishTable();
  } catch (error) {
    await noteFailure(db, `Removing a deleted event's row from HubSpot: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// ───────────────────────────── pull, and catching up on pushes

export type SyncTrigger = "list" | "button" | "cron";
export type SyncResult =
  | { skipped: "not_configured" | "busy" | "recent" }
  | { skipped?: undefined; created: number; updated: number; pushed: number; removed: number; unlisted: number; ignored: number; error?: string };

const SYNC_LEASE = "hubspot-sync";
const THROTTLE_LEASE = "hubspot-throttle";

/** The sync the events list and the cron ask for: at most once a minute. */
export async function maybeSyncWithHubSpot(db: Db, trigger: SyncTrigger): Promise<SyncResult> {
  if (!hubspotEnabled()) return { skipped: "not_configured" };
  if (!(await acquireLease(db, THROTTLE_LEASE, 60_000))) return { skipped: "recent" };
  return syncWithHubSpot(db, trigger);
}

/** One full sync, both ways. Records itself in Activity when it changed anything or failed. */
export async function syncWithHubSpot(db: Db, trigger: SyncTrigger): Promise<SyncResult> {
  if (!hubspotEnabled()) return { skipped: "not_configured" };
  const lease = await acquireLease(db, SYNC_LEASE, 120_000);
  if (!lease) return { skipped: "busy" };
  const counts = { created: 0, updated: 0, pushed: 0, removed: 0, unlisted: 0, ignored: 0 };
  let changedRows = false;
  try {
    const hubspot = await servicePrincipal(db, "HubSpot");
    const schema = await readSchema();
    const rows = await readRows();
    const tracked = await db.select().from(event).where(isNotNull(event.hubspotRowId));
    const numbers = rows.map((r) => decode(schema.col.id, r.values?.[schema.col.id!.name]) as string | null).filter((n): n is string => Boolean(n));
    const named = numbers.length ? await db.select().from(event).where(inArray(event.number, numbers)) : [];
    const byNumber = new Map(named.map((e) => [e.number, e]));
    const byRow = new Map([...tracked, ...named].filter((e) => e.hubspotRowId).map((e) => [e.hubspotRowId!, e]));
    const seen = new Set<string>();
    const handled = new Set<string>();

    for (const row of rows) {
      const rowId = String(row.id);
      seen.add(rowId);
      const rowAt = toDate(row.updatedAt);
      const number = decode(schema.col.id, row.values?.[schema.col.id!.name]) as string | null;
      let current = (number ? byNumber.get(number) : undefined) ?? byRow.get(rowId);
      const fields = fieldsFromRow(row, schema, current);
      if (!fields.name || fields.name.length < 2) {
        counts.ignored++;
        continue;
      }

      if (!current) {
        if (number) {
          // The row names an event this instance does not have (deleted here, or from another instance): leave it alone.
          counts.ignored++;
          continue;
        }
        // A new row made in HubSpot: it becomes a live event, and the row learns the event's number.
        const made = await invoke<{ id: string; number: string }>(db, hubspot, "hubspot.import_row", { rowId, rowUpdatedAt: rowAt.toISOString(), fields });
        if (made.status !== "ok") throw new Error(`Could not create an event from HubSpot row ${rowId}: ${JSON.stringify(made)}`);
        const back = await updateRow(rowId, { values: { [schema.col.id!.name]: made.output.number } });
        changedRows = true;
        await record(db, made.output.id, { rowId, syncedAt: toDate(back.updatedAt) });
        counts.created++;
        handled.add(made.output.id);
        continue;
      }

      handled.add(current.id);
      if (current.hubspotRowId !== rowId || current.unlistedAt) await record(db, current.id, { rowId, unlisted: false });
      if (!number) {
        // Our own row lost its number, or the write-back failed last time: put it back.
        const back = await updateRow(rowId, { values: { [schema.col.id!.name]: current.number } });
        changedRows = true;
        await record(db, current.id, { syncedAt: later(toDate(back.updatedAt), current.updatedAt) });
        continue;
      }
      const since = current.hubspotSyncedAt?.getTime() ?? 0;
      if (rowAt.getTime() <= since) continue; // nothing new in HubSpot
      const localChanged = current.updatedAt.getTime() > since;
      if (localChanged && current.updatedAt.getTime() > rowAt.getTime() && isListed(current)) {
        // Both changed, ours is newer: ours wins.
        await updateRow(rowId, rowFromEvent(current, schema)).then((r) => record(db, current!.id, { syncedAt: later(toDate(r.updatedAt), current!.updatedAt) }));
        changedRows = true;
        counts.pushed++;
        continue;
      }
      const differs = (Object.keys(fields) as (keyof RowFields)[]).some((k) => {
        const theirs = fields[k];
        if (theirs === null && (k === "name" || k === "slug" || k === "status")) return false;
        const ours = current![k as keyof EventRow];
        const mine = ours instanceof Date ? ours.toISOString() : (ours as string | null) ?? null;
        if (k === "status") return theirs !== mine && (mine === "live" || mine === "closed");
        return (theirs ?? null) !== mine;
      });
      if (!differs) {
        await record(db, current.id, { syncedAt: rowAt });
        continue;
      }
      const applied = await invoke(db, hubspot, "hubspot.apply_row", { eventId: current.id, rowUpdatedAt: rowAt.toISOString(), fields });
      if (applied.status !== "ok") throw new Error(`Could not update ${current.number} from HubSpot: ${JSON.stringify(applied)}`);
      counts.updated++;
    }

    // Events whose row was removed in HubSpot: unlisted, never deleted.
    for (const e of tracked) {
      if (seen.has(e.hubspotRowId!) || e.unlistedAt) continue;
      if (isListed(e)) {
        await record(db, e.id, { unlisted: true });
        counts.unlisted++;
      } else {
        await record(db, e.id, { rowId: null, syncedAt: null });
      }
      handled.add(e.id);
    }

    // Catch up: public events never sent or changed since the last sync (a failed push is retried here).
    const pending = await db.select().from(event);
    let schemaForPush: Schema | null = schema;
    for (const e of pending) {
      if (handled.has(e.id) || e.unlistedAt) continue;
      const due = isListed(e) ? !e.hubspotRowId || e.updatedAt.getTime() > (e.hubspotSyncedAt?.getTime() ?? 0) : Boolean(e.hubspotRowId);
      if (!due) continue;
      const { outcome, schema: s } = await pushOne(db, e, schemaForPush);
      schemaForPush = s;
      if (outcome === "pushed") counts.pushed++;
      if (outcome === "removed") counts.removed++;
      if (outcome !== "nothing") changedRows = true;
    }

    if (changedRows) await publishTable();
    await setProperty(db, ERROR_KEY, null);
    await setProperty(db, LAST_KEY, new Date().toISOString());
    if (counts.created + counts.updated + counts.pushed + counts.removed + counts.unlisted > 0 || trigger === "button") {
      await invoke(db, hubspot, "hubspot.sync_report", { trigger, ...counts });
    }
    return counts;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await noteFailure(db, message);
    try {
      await invoke(db, await servicePrincipal(db, "HubSpot"), "hubspot.sync_report", { trigger, ...counts, error: message.slice(0, 500) });
    } catch { /* the failure is already kept for admins */ }
    return { ...counts, error: message };
  } finally {
    await releaseLease(db, SYNC_LEASE, lease);
  }
}

/** The table's columns and which part of an event each one holds, for the Settings screen. */
export async function describeTable(): Promise<{ name: string; columns: { name: string; label: string; type: string; role: string | null }[] }> {
  const s = resolveColumns(await call<Table>("GET", `/cms/v3/hubdb/tables/${hubspotTableId()}`));
  const roleOf = (c: Column) => (Object.entries(s.col).find(([, col]) => col?.name === c.name)?.[0] ?? null);
  return { name: s.table.label ?? s.table.name, columns: s.table.columns.map((c) => ({ name: c.name, label: c.label, type: c.type, role: roleOf(c) })) };
}

