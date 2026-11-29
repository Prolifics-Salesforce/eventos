/** Event banners: uploaded pictures, the standard Prolifics pictures, and the address that serves them. */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/db/client";
import { event, eventBanner, sysAudit } from "@/db/schema";
import { loadPrincipal, type Principal } from "@/platform/principal";
import { createUser, ensurePlatform } from "@/platform/seed";
import { invoke } from "@/platform/tools";
import { defaultBanner, HOUSE_BANNERS } from "@/components/poster";
import "@/rules";

let db: Db;
let organiser: Principal;
let viewer: Principal;
// The smallest valid PNG: one transparent pixel.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

beforeAll(async () => {
  db = await openDb();
  await ensurePlatform(db);
  organiser = (await loadPrincipal(db, await createUser(db, { name: "Bea", kind: "human", email: "bea@banner.test", roles: ["organiser"] })))!;
  viewer = (await loadPrincipal(db, await createUser(db, { name: "Vic", kind: "human", email: "vic@banner.test", roles: ["viewer"] })))!;
});

const newEvent = async () => {
  const r = await invoke<{ id: string }>(db, organiser, "event.create", { name: "Banner Summit", kind: "field" });
  if (r.status !== "ok") throw new Error(JSON.stringify(r));
  return r.output.id;
};

describe("event banners", () => {
  it("stores an uploaded picture, points the event at it, and keeps the picture out of the audit ledger", async () => {
    const id = await newEvent();
    const r = await invoke<{ banner: string }>(db, organiser, "event.set_banner", { eventId: id, image: PNG });
    expect(r.status).toBe("ok");
    const [e] = await db.select().from(event).where(eq(event.id, id));
    expect(e.coverImageUrl?.startsWith(`/banners/${id}?v=`)).toBe(true);
    const [b] = await db.select().from(eventBanner).where(eq(eventBanner.eventId, id));
    expect(b.mime).toBe("image/png");
    const calls = await db.select().from(sysAudit).where(eq(sysAudit.tool, "event.set_banner"));
    expect(JSON.stringify(calls.map((c) => c.input))).not.toContain("iVBORw0KGgo");
  });

  it("goes back to the standard picture when the banner is removed", async () => {
    const id = await newEvent();
    await invoke(db, organiser, "event.set_banner", { eventId: id, image: PNG });
    expect((await invoke(db, organiser, "event.set_banner", { eventId: id, image: null })).status).toBe("ok");
    const [e] = await db.select().from(event).where(eq(event.id, id));
    expect(e.coverImageUrl).toBeNull();
    expect(await db.select().from(eventBanner).where(eq(eventBanner.eventId, id))).toHaveLength(0);
  });

  it("refuses anything that is not a picture, and anyone who cannot edit events", async () => {
    const id = await newEvent();
    expect((await invoke(db, organiser, "event.set_banner", { eventId: id, image: "data:text/html;base64,PGgxPmhpPC9oMT4=" })).status).toBe("invalid");
    expect((await invoke(db, organiser, "event.set_banner", { eventId: id, image: "https://example.com/x.png" })).status).toBe("invalid");
    expect((await invoke(db, viewer, "event.set_banner", { eventId: id, image: PNG })).status).toBe("denied");
  });

  it("gives every event one of the standard pictures, always the same one", () => {
    const a = "0b7d6a4e-1c2f-4e2a-9c3b-5d6e7f8a9b0c";
    expect(HOUSE_BANNERS).toContain(defaultBanner(a));
    expect(defaultBanner(a)).toBe(defaultBanner(a));
  });
});
