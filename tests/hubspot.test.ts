/** Two-way sync with the HubSpot "Happenings" table, against a stand-in for the HubDB v3 API. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/db/client";
import { contact, event, registration, sysAudit } from "@/db/schema";
import { drainEvents } from "@/platform/events";
import { firstSentences, hubspotStatus, resolveColumns, setHubSpotFetch, syncWithHubSpot } from "@/platform/hubspot";
import { loadPrincipal, type Principal } from "@/platform/principal";
import { createUser, ensurePlatform, servicePrincipal } from "@/platform/seed";
import { invoke } from "@/platform/tools";
import "@/rules";

// ───────────── a stand-in HubSpot: one table, draft rows, a publish counter

type FakeRow = { id: string; updatedAt: string; values: Record<string, unknown>; path?: string | null; name?: string | null };
const COLUMNS = [
  { id: 1, name: "prolifics_events_id", label: "Prolifics Events ID", type: "TEXT" },
  { id: 2, name: "name", label: "Name", type: "TEXT" },
  { id: 3, name: "slug", label: "Slug", type: "TEXT" },
  { id: 4, name: "event_location", label: "Location", type: "TEXT" },
  { id: 5, name: "summary", label: "Summary", type: "TEXT" },
  { id: 6, name: "body", label: "Body", type: "RICHTEXT" },
  { id: 7, name: "start_date", label: "Start date", type: "DATETIME" },
  { id: 8, name: "end_date", label: "End date", type: "DATETIME" },
  { id: 9, name: "image", label: "Image", type: "IMAGE" },
  { id: 10, name: "registration_url", label: "Registration URL", type: "URL" },
  { id: 11, name: "status", label: "Status", type: "SELECT", options: [{ id: 1, name: "Upcoming" }, { id: 2, name: "Closed" }] },
  { id: 12, name: "type", label: "Type", type: "SELECT", options: [{ id: 1, name: "Event" }, { id: 2, name: "Webinar" }] },
];
const hub = { rows: new Map<string, FakeRow>(), nextId: 1000, publishes: 0, calls: [] as string[], failWith: 0, clock: Date.now() };
/** HubSpot's clock: real time, always moving forward between calls, as the real service's does. */
const tick = () => new Date((hub.clock = Math.max(hub.clock + 1_000, Date.now()))).toISOString();
/** Someone editing the table in HubSpot. */
const editInHubSpot = (id: string, values: Record<string, unknown>) => {
  const row = hub.rows.get(id)!;
  Object.assign(row.values, values);
  row.updatedAt = tick();
};
const addInHubSpot = (values: Record<string, unknown>) => {
  const id = String(hub.nextId++);
  hub.rows.set(id, { id, updatedAt: tick(), values });
  return id;
};

const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  hub.calls.push(`${method} ${url.pathname}`);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (hub.failWith) return json({ message: "HubSpot is down" }, hub.failWith);
  const base = "/cms/v3/hubdb/tables/608654438";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  if (method === "GET" && url.pathname === base) return json({ id: "608654438", name: "happenings", label: "Happenings", useForPages: false, columns: COLUMNS });
  if (method === "GET" && url.pathname === `${base}/rows/draft`) return json({ total: hub.rows.size, results: [...hub.rows.values()].map((r) => structuredClone(r)) });
  if (method === "POST" && url.pathname === `${base}/rows`) {
    const id = String(hub.nextId++);
    const row = { id, updatedAt: tick(), values: body.values, name: body.name ?? null, path: body.path ?? null };
    hub.rows.set(id, row);
    return json(row, 201);
  }
  const m = url.pathname.match(/\/rows\/(\d+)\/draft$/);
  if (m && method === "PATCH") {
    const row = hub.rows.get(m[1]);
    if (!row) return json({ message: "not found" }, 404);
    Object.assign(row.values, body.values);
    row.updatedAt = tick();
    return json(row);
  }
  if (m && method === "DELETE") {
    hub.rows.delete(m[1]);
    return new Response(null, { status: 204 });
  }
  if (method === "POST" && url.pathname === `${base}/draft/publish`) {
    hub.publishes++;
    return json({ id: "608654438", columns: COLUMNS });
  }
  return json({ message: `no route ${method} ${url.pathname}` }, 404);
};

let db: Db;
let organiser: Principal;
const ok = async <T>(tool: string, input: unknown, who: Principal = organiser): Promise<T> => {
  const r = await invoke<T>(db, who, tool, input);
  if (r.status !== "ok") throw new Error(`${tool}: ${JSON.stringify(r)}`);
  return r.output;
};
const get = async (id: string) => (await db.select().from(event).where(eq(event.id, id)))[0];
const rowOf = async (id: string) => hub.rows.get((await get(id)).hubspotRowId!)!;
/** What the server does after a save: deliver the domain events, which push to HubSpot. */
const settle = () => drainEvents(db, 200);

beforeAll(async () => {
  process.env.HUBSPOT_SERVICE_KEY = "test-key";
  process.env.APP_URL = "https://events.test";
  setHubSpotFetch(fakeFetch);
  db = await openDb();
  await ensurePlatform(db);
  organiser = (await loadPrincipal(db, await createUser(db, { name: "Hana", kind: "human", email: "hana@hub.test", roles: ["organiser"] })))!;
  await settle();
});
afterAll(() => {
  delete process.env.HUBSPOT_SERVICE_KEY;
});
beforeEach(() => {
  hub.failWith = 0;
});

const liveEvent = async (name: string, extra: Record<string, unknown> = {}) => {
  const e = await ok<{ id: string; number: string }>("event.create", { name, kind: "field", startsAt: "2027-03-10T10:00:00+05:30", endsAt: "2027-03-10T17:00:00+05:30", venue: "HICC" });
  if (Object.keys(extra).length) await ok("event.update", { eventId: e.id, ...extra });
  await ok("event.set_status", { eventId: e.id, status: "live" });
  await settle();
  return e;
};

describe("reading the table", () => {
  it("finds each column by its name or its label", () => {
    const s = resolveColumns({ id: 1, name: "t", columns: COLUMNS });
    expect(s.col.location?.name).toBe("event_location");
    expect(s.col.start?.name).toBe("start_date");
    expect(s.col.registration?.name).toBe("registration_url");
  });
  it("takes the first two sentences for the summary", () => {
    expect(firstSentences("One. Two! Three? Four.")).toBe("One. Two!");
    expect(firstSentences(null)).toBeNull();
  });
});

describe("pushing to HubSpot", () => {
  it("never sends a draft", async () => {
    const before = hub.rows.size;
    await ok("event.create", { name: "Quiet draft", kind: "field" });
    await settle();
    expect(hub.rows.size).toBe(before);
  });

  it("writes a live event's row with every mapped column, then publishes", async () => {
    const publishes = hub.publishes;
    const e = await liveEvent("Partner Summit", { description: "A day for partners. Talks and demos. Dinner after." });
    const ev = await get(e.id);
    const row = await rowOf(e.id);
    expect(row.values).toMatchObject({
      prolifics_events_id: e.number, name: "Partner Summit", slug: ev.slug, event_location: "HICC",
      summary: "A day for partners. Talks and demos.", body: "<p>A day for partners. Talks and demos. Dinner after.</p>",
      start_date: new Date("2027-03-10T10:00:00+05:30").getTime(), registration_url: `https://events.test/e/${ev.slug}`,
      status: { id: "1", name: "Upcoming", type: "option" }, type: { id: "1", name: "Event", type: "option" },
    });
    expect((row.values.image as { url: string }).url).toMatch(/^https:\/\/events\.test\/brand\/event-/);
    expect(hub.publishes).toBeGreaterThan(publishes);
    // The row's updatedAt, or the event's own save time if our clock is ahead of HubSpot's, so a push is never repeated.
    expect(ev.hubspotSyncedAt!.getTime()).toBe(Math.max(Date.parse(row.updatedAt), ev.updatedAt.getTime()));
  });

  it("calls an online-only event a Webinar at location Online, and a closed one Closed", async () => {
    const e = await ok<{ id: string }>("event.create", { name: "Data Webinar", kind: "field" });
    await ok("event.update", { eventId: e.id, onlineUrl: "https://meet.example.com/x" });
    await ok("event.set_status", { eventId: e.id, status: "live" });
    await settle();
    expect((await rowOf(e.id)).values).toMatchObject({ event_location: "Online", type: { name: "Webinar" } });
    await ok("event.set_status", { eventId: e.id, status: "closed" });
    await settle();
    expect((await rowOf(e.id)).values.status).toMatchObject({ name: "Closed" });
  });

  it("updates the same row when details are saved while live", async () => {
    const e = await liveEvent("Rename Me");
    const rowId = (await get(e.id)).hubspotRowId;
    await ok("event.update", { eventId: e.id, name: "Renamed Summit" });
    await settle();
    expect((await get(e.id)).hubspotRowId).toBe(rowId);
    expect(hub.rows.get(rowId!)!.values.name).toBe("Renamed Summit");
  });

  it("removes the row when the event goes back to draft, and when it is deleted", async () => {
    const e = await liveEvent("Short Lived");
    const rowId = (await get(e.id)).hubspotRowId!;
    await ok("event.set_status", { eventId: e.id, status: "draft" });
    await settle();
    expect(hub.rows.has(rowId)).toBe(false);
    expect((await get(e.id)).hubspotRowId).toBeNull();

    const d = await liveEvent("To Delete");
    const dRow = (await get(d.id)).hubspotRowId!;
    await ok("event.delete", { eventId: d.id, confirm: true });
    await settle();
    expect(hub.rows.has(dRow)).toBe(false);
  });

  it("will not delete an event that has guests: cancel it instead", async () => {
    const e = await liveEvent("Has Guests");
    const [c] = await db.insert(contact).values({ firstName: "Gia", email: "gia@hub.test" }).returning();
    await db.insert(registration).values({ eventId: e.id, contactId: c.id, number: "REGHUB01", status: "registered" });
    const r = await invoke(db, organiser, "event.delete", { eventId: e.id, confirm: true });
    expect(r.status).toBe("error");
  });

  it("never blocks a save when HubSpot fails, and tells admins", async () => {
    hub.failWith = 500;
    const e = await ok<{ id: string }>("event.create", { name: "Saved Anyway", kind: "field" });
    await ok("event.set_status", { eventId: e.id, status: "live" });
    await settle();
    expect((await get(e.id)).status).toBe("live");
    expect((await hubspotStatus(db)).lastError?.message).toMatch(/HubSpot is down|500/);
    // The next sync catches up.
    hub.failWith = 0;
    await syncWithHubSpot(db, "button");
    expect((await get(e.id)).hubspotRowId).toBeTruthy();
    expect((await hubspotStatus(db)).lastError).toBeNull();
  });
});

describe("pulling from HubSpot", () => {
  it("turns a new row into a live event and writes its number back", async () => {
    const id = addInHubSpot({ name: "Made in HubSpot", slug: "made-in-hubspot", event_location: "Taj, Mumbai", body: "<p>Hello there.</p>", start_date: Date.parse("2027-05-01T04:30:00Z") });
    const result = await syncWithHubSpot(db, "button");
    expect(result).toMatchObject({ created: 1 });
    const [e] = await db.select().from(event).where(eq(event.hubspotRowId, id));
    expect(e).toMatchObject({ name: "Made in HubSpot", status: "live", origin: "hubspot", venue: "Taj, Mumbai", description: "Hello there.", slug: "made-in-hubspot" });
    expect(hub.rows.get(id)!.values.prolifics_events_id).toBe(e.number);
    // Nothing more to do on the next sync, and no echo back.
    expect(await syncWithHubSpot(db, "button")).toMatchObject({ created: 0, updated: 0, pushed: 0 });
  });

  it("updates an event from a newer row, without sending it back", async () => {
    const e = await liveEvent("Pull Target");
    const rowId = (await get(e.id)).hubspotRowId!;
    editInHubSpot(rowId, { name: "Pull Target, edited in HubSpot" });
    const patches = hub.calls.filter((c) => c.startsWith("PATCH")).length;
    expect(await syncWithHubSpot(db, "cron")).toMatchObject({ updated: 1 });
    await settle();
    expect((await get(e.id)).name).toBe("Pull Target, edited in HubSpot");
    expect(hub.calls.filter((c) => c.startsWith("PATCH")).length).toBe(patches);
    expect(await syncWithHubSpot(db, "cron")).toMatchObject({ updated: 0, pushed: 0 });
  });

  it("lets the newer side win when both changed", async () => {
    const e = await liveEvent("Both Sides");
    const rowId = (await get(e.id)).hubspotRowId!;
    editInHubSpot(rowId, { name: "HubSpot version" });
    // A local edit made later than the HubSpot one, before the push went out.
    await db.update(event).set({ name: "Local version", updatedAt: new Date(hub.clock + 60_000) }).where(eq(event.id, e.id));
    await syncWithHubSpot(db, "button");
    expect(hub.rows.get(rowId)!.values.name).toBe("Local version");
    expect((await get(e.id)).name).toBe("Local version");
  });

  it("skips rows with an empty name", async () => {
    addInHubSpot({ name: "", slug: "nameless" });
    const r = await syncWithHubSpot(db, "button");
    expect(r).toMatchObject({ created: 0 });
    expect((await db.select().from(event).where(eq(event.slug, "nameless"))).length).toBe(0);
  });

  it("unlists an event whose row was removed in HubSpot, keeping its guests", async () => {
    const e = await liveEvent("Removed There");
    const [c] = await db.insert(contact).values({ firstName: "Ravi", email: "ravi@hub.test" }).returning();
    await db.insert(registration).values({ eventId: e.id, contactId: c.id, number: "REGHUB02", status: "registered" });
    hub.rows.delete((await get(e.id)).hubspotRowId!);
    expect(await syncWithHubSpot(db, "button")).toMatchObject({ unlisted: 1 });
    const after = await get(e.id);
    expect(after.unlistedAt).not.toBeNull();
    expect(after.status).toBe("live");
    expect((await db.select().from(registration).where(eq(registration.eventId, e.id))).length).toBe(1);
    // An unlisted event is not sent back to the website.
    await syncWithHubSpot(db, "button");
    expect([...hub.rows.values()].some((r) => r.values.prolifics_events_id === e.number)).toBe(false);
  });

  it("records syncs in Activity as the HubSpot account", async () => {
    const hubspot = await servicePrincipal(db, "HubSpot");
    const rows = await db.select().from(sysAudit).where(eq(sysAudit.actorId, hubspot.id));
    expect(rows.some((r) => r.tool === "hubspot.sync_report")).toBe(true);
    expect(rows.some((r) => r.tool === "hubspot.import_row")).toBe(true);
  });
});
