import Link from "@/components/slot";
import { asc, count, eq, isNotNull, and } from "drizzle-orm";
import { getDb } from "@/db/client";
import { event, registration } from "@/db/schema";
import { createEventAction } from "@/app/actions";
import { countdown } from "@/lib/describe";
import { Poster, hueStyle, HOUSE_BANNERS } from "@/components/poster";
import { BannerPicker } from "@/components/banner-picker";
import { DEFAULT_TIMEZONE, timeZones } from "@/lib/when";
import { can, requirePrincipal } from "@/lib/session";
import { Denied } from "@/components/denied";
import { after } from "next/server";
import { hubspotEnabled, hubspotStatus, maybeSyncWithHubSpot } from "@/platform/hubspot";
import { syncHubSpotAction } from "@/app/actions";


const KIND = { booth: "Booth", field: "Field event", conference: "Conference" } as const;

export default async function Events({ searchParams }: { searchParams: Promise<{ notice?: string; ok?: string }> }) {
  const { notice, ok } = await searchParams;
  const me = await requirePrincipal();
  if (!can(me, "event.read")) return <Denied title="Events" />;
  const db = await getDb();
  const [rows, checked] = await Promise.all([
    db.select({ event, registrations: count(registration.id) }).from(event)
      .leftJoin(registration, eq(registration.eventId, event.id)).groupBy(event.id).orderBy(asc(event.startsAt)),
    db.select({ eventId: registration.eventId, n: count() }).from(registration).where(and(isNotNull(registration.checkedInAt))).groupBy(registration.eventId),
  ]);
  // Rows added or changed in HubSpot arrive on their own: a sync runs after this page is sent, at most once a minute.
  const hubspot = hubspotEnabled();
  if (hubspot) after(async () => { await maybeSyncWithHubSpot(db, "list").catch(() => undefined); });
  const sync = hubspot ? await hubspotStatus(db) : null;
  return (
    <>
      <div className="head"><div><h1>Events</h1><p className="muted">Booths, field events and conferences, in date order.</p></div>
        {hubspot && can(me, "integration.sync") && <form action={syncHubSpotAction}><button type="submit" className="ghost" title={sync?.lastSync ? `Last synced ${new Date(sync.lastSync).toLocaleString("en-IN", { timeZone: DEFAULT_TIMEZONE })}` : "Not synced yet"}>Sync with HubSpot</button></form>}
      </div>
      {notice && <div className="notice">{notice}</div>}
      {ok && <div className="notice good">{ok}</div>}
      {sync?.lastError && can(me, "admin.manage") && <div className="notice">The HubSpot sync failed at {new Date(sync.lastError.at).toLocaleString("en-IN", { timeZone: DEFAULT_TIMEZONE })}: {sync.lastError.message} Saving events still works; the next sync tries again.</div>}
      {can(me, "event.write") && <details className="add" open={rows.length === 0}>
        <summary>+ New event</summary>
        <form action={createEventAction} className="stack">
          <div className="row" style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <label style={{ flexBasis: 280 }}>Name<input name="name" required minLength={2} placeholder="Hyderabad Partner Summit" /></label>
            <label>Type<select name="kind" defaultValue="booth"><option value="booth">Booth at someone else's show</option><option value="field">Field event we host</option><option value="conference">Conference with sessions</option></select></label>
            <label>Starts<input name="startsAt" type="datetime-local" /></label>
            <label>Time zone<select name="timezone" defaultValue={DEFAULT_TIMEZONE}>{timeZones().map((z) => <option key={z}>{z}</option>)}</select></label>
            <label>Venue<input name="venue" placeholder="HICC, Hyderabad" /></label>
          </div>
          <label>What is this event for? Agents plan from this.<textarea name="brief" placeholder="Who should come, how many, and what a good result looks like." /></label>
          <BannerPicker fallback={HOUSE_BANNERS[0]} />
          <div><button type="submit">Create draft</button></div>
        </form>
      </details>}
      {rows.length === 0 ? <div className="empty">No events yet.{can(me, "event.write") ? " Create the first one above." : ""}</div> : (
        <div className="board">
          {rows.map(({ event: e, registrations }) => {
            const inCount = checked.find((c) => c.eventId === e.id)?.n ?? 0;
            return (
              <Link key={e.id} href={`/events/${e.id}`} className="evcard" style={hueStyle(e.id)}>
                <Poster event={e} size="wide"><span className={`pill ${e.status}`}>{e.unlistedAt ? "unlisted" : e.status}</span></Poster>
                <div className="body">
                  <div className="title">{e.name}</div>
                  <div className="small muted">{KIND[e.kind]}{e.venue ? ` · ${e.venue}` : ""}{e.origin === "hubspot" ? " · from HubSpot" : ""}</div>
                  <div className="meta">
                    <span className="small muted">{registrations} registered{inCount > 0 ? ` · ${inCount} in` : ""}</span>
                    <span className="small faint">{countdown(e.startsAt)}</span>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </>
  );
}
