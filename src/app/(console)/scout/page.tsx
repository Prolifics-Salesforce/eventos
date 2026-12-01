import Link from "@/components/slot";
import { and, asc, count, desc, eq, gte, or, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { discovery, type DiscoveryStatus } from "@/db/schema";
import { addOutsideEventAction, dismissFindAction, runScoutAction, scoutSettingsAction } from "@/app/room-actions";
import { DEFAULT_FOCUS, DEFAULT_REGION, lastScoutRun, scoutEnabled } from "@/agents/scout";
import { Denied } from "@/components/denied";
import { LiveRefresh } from "@/components/live-refresh";
import { ago } from "@/lib/describe";
import { can, requirePrincipal } from "@/lib/session";
import { DEFAULT_TIMEZONE } from "@/lib/when";
import { getProperty } from "@/platform/properties";

export const dynamic = "force-dynamic";
/** "Search now" runs the Scout after this page answers; a pass can take a few minutes. */
export const maxDuration = 300;

const KIND_LABEL: Record<string, string> = { official: "Official page", news: "News", social: "Social media", listing: "Event listing", other: "Web page" };
const dateText = (d: string | null) => (d ? new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`)) : "Date not known");

/** What the Scout agent found on the web, each with where it read it. For admins. */
export default async function Scout({ searchParams }: { searchParams: Promise<{ notice?: string; ok?: string; show?: string }> }) {
  const me = await requirePrincipal();
  if (!can(me, "scout.review")) return <Denied title="Scout" />;
  const { notice, ok, show: asked } = await searchParams;
  const show: DiscoveryStatus = asked === "added" || asked === "dismissed" ? asked : "new";
  const db = await getDb();
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = or(gte(discovery.startsOn, today), isNull(discovery.startsOn));
  const [finds, counts, run, started, focus, region] = await Promise.all([
    db.select().from(discovery).where(and(eq(discovery.status, show), show === "new" ? upcoming : undefined))
      .orderBy(show === "new" ? asc(discovery.startsOn) : desc(discovery.updatedAt)).limit(80),
    db.select({ status: discovery.status, n: count() }).from(discovery).where(upcoming).groupBy(discovery.status),
    lastScoutRun(db),
    getProperty(db, "scout:started"),
    getProperty(db, "scout:focus"),
    getProperty(db, "scout:region"),
  ]);
  const n = (s: DiscoveryStatus) => counts.find((c) => c.status === s)?.n ?? 0;
  const enabled = scoutEnabled();
  // A pass asked for in the last ten minutes that has not reported back is still searching.
  const searching = !!started && Date.now() - new Date(started).getTime() < 10 * 60_000 && (!run || run.at < started);

  return (
    <>
      {searching && <LiveRefresh every={5000} />}
      <div className="head">
        <div>
          <h1>Scout</h1>
          <p className="muted">The research agent searches the web every morning for events in {region || DEFAULT_REGION} worth sending people to, and shows where it read about each one. Add one and it becomes an outside event with its own team room.</p>
        </div>
        <div className="actions">
          <form action={runScoutAction}><button className="primary" type="submit" disabled={!enabled || searching}>{searching ? "Searching…" : "Search now"}</button></form>
          <Link className="button ghost" href="/rooms">Team rooms</Link>
        </div>
      </div>
      {notice && <div className="notice">{notice}</div>}
      {ok && <div className="notice good">{ok}</div>}
      {!enabled && <div className="notice">The Scout searches the web through Claude. Add <code>ANTHROPIC_API_KEY</code> to the server's settings to switch it on.</div>}
      {searching ? (
        <div className="notice quiet"><span className="live-dot" /> The Scout is searching the web now. This page fills in as soon as it finishes, usually within a few minutes.</div>
      ) : run && (
        <p className="small muted">
          Last search {ago(new Date(run.at))} ({run.trigger === "daily" ? "the morning run" : "asked for by hand"}): {run.searches} web searches, {run.recorded} new {run.recorded === 1 ? "event" : "events"}{run.merged ? `, ${run.merged} already known with new sources` : ""}.
          {run.error ? <span style={{ color: "var(--rose)" }}> It stopped early: {run.error}</span> : null}
        </p>
      )}

      <nav className="tabs" aria-label="Finds">
        {(["new", "added", "dismissed"] as const).map((s) => (
          <Link key={s} href={s === "new" ? "/scout" : `/scout?show=${s}`} className={s === show ? "on" : ""}>{s === "new" ? "To review" : s === "added" ? "Added" : "Set aside"}{n(s) ? <small>{n(s)}</small> : null}</Link>
        ))}
      </nav>

      {finds.length === 0 ? (
        <div className="empty">{show === "new" ? (enabled ? "Nothing waiting. The Scout searches every morning; press Search now to look straight away." : "Nothing yet.") : "Nothing here."}</div>
      ) : (
        <div className="finds">
          {finds.map((f) => (
            <article key={f.id} className="find">
              <header>
                <span className="date-tile"><small>{f.startsOn ? new Intl.DateTimeFormat("en-IN", { month: "short", timeZone: "UTC" }).format(new Date(`${f.startsOn}T00:00:00Z`)) : "?"}</small><b>{f.startsOn ? Number(f.startsOn.slice(8)) : "–"}</b></span>
                <span className="grow">
                  <h3>{f.name}</h3>
                  <span className="small muted">{[f.host, f.city, f.venue].filter(Boolean).join(" · ")}</span>
                  <span className="small muted">{dateText(f.startsOn)}{f.endsOn && f.endsOn !== f.startsOn ? ` to ${dateText(f.endsOn)}` : ""}</span>
                </span>
                <span className="tags">
                  {f.kind && <span className="pill">{f.kind}</span>}
                  <span className={`pill conf-${f.confidence ?? "medium"}`} title="How sure the Scout is of the date and place">{f.confidence ?? "medium"} confidence</span>
                  {f.seen > 1 && <span className="pill" title="Found again on later searches">seen {f.seen}×</span>}
                </span>
              </header>
              {f.summary && <p>{f.summary}</p>}
              {f.why && <p className="why"><b>Why it matters:</b> {f.why}</p>}
              <details className="sources" open={show === "new"}>
                <summary>Where the Scout read it <small>{f.sources.length} {f.sources.length === 1 ? "source" : "sources"}</small></summary>
                <ol>
                  {f.url && !f.sources.some((s) => s.url === f.url) && <li><span className="pill official">Official page</span> <a href={f.url} target="_blank" rel="noopener noreferrer">{f.url}</a></li>}
                  {f.sources.map((s) => (
                    <li key={s.url}>
                      <span className={`pill ${s.kind}`}>{KIND_LABEL[s.kind] ?? s.kind}</span> <a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a>
                      <span className="host small faint">{hostOf(s.url)}</span>
                      {s.quote && <blockquote>"{s.quote}"</blockquote>}
                    </li>
                  ))}
                </ol>
              </details>
              <footer>
                {f.status === "new" && (
                  <>
                    <details className="add-find">
                      <summary className="button primary">Add this event</summary>
                      <form action={addOutsideEventAction} className="grid-form">
                        <input type="hidden" name="discoveryId" value={f.id} /><input type="hidden" name="timezone" value={DEFAULT_TIMEZONE} />
                        <label className="wide">Name<input name="name" required defaultValue={f.name} maxLength={160} /></label>
                        <label>Hosted by<input name="hostName" defaultValue={f.host ?? ""} maxLength={160} /></label>
                        <label>Where<input name="venue" defaultValue={[f.venue, f.city].filter(Boolean).join(", ")} maxLength={200} /></label>
                        <label>Starts<input name="startsAt" type="datetime-local" required defaultValue={f.startsOn ? `${f.startsOn}T09:30` : ""} /></label>
                        <label>Ends<input name="endsAt" type="datetime-local" defaultValue={f.endsOn ? `${f.endsOn}T18:00` : f.startsOn ? `${f.startsOn}T18:00` : ""} /></label>
                        <label>Event's own page<input name="sourceUrl" type="url" defaultValue={f.url ?? f.sources[0]?.url ?? ""} /></label>
                        <label>Team budget, INR<input name="teamBudget" inputMode="numeric" placeholder="Optional" /></label>
                        <label className="wide">Notes for the team<textarea name="description" rows={3} defaultValue={[f.summary, f.why].filter(Boolean).join("\n\n")} maxLength={8000} /></label>
                        <div className="wide"><button className="primary" type="submit">Add and choose who goes</button></div>
                      </form>
                    </details>
                    <form action={dismissFindAction}><input type="hidden" name="discoveryId" value={f.id} /><button className="ghost" type="submit">Set aside</button></form>
                  </>
                )}
                {f.status === "added" && f.eventId && <Link className="button" href={`/rooms/${f.eventId}`}>Open the team room</Link>}
                {f.status === "dismissed" && <form action={dismissFindAction}><input type="hidden" name="discoveryId" value={f.id} /><input type="hidden" name="restore" value="1" /><button className="ghost" type="submit">Bring back</button></form>}
                <span className="small faint">Found {ago(f.createdAt)}</span>
              </footer>
            </article>
          ))}
        </div>
      )}

      <details className="add section" style={{ marginTop: 28 }}>
        <summary>What the Scout looks for</summary>
        <form action={scoutSettingsAction} className="stack">
          <label>Where<input name="region" maxLength={200} defaultValue={region ?? ""} placeholder={DEFAULT_REGION} /></label>
          <label>What the company does and what events to look for<textarea name="focus" rows={6} maxLength={3000} defaultValue={focus ?? ""} placeholder={DEFAULT_FOCUS} /></label>
          <p className="small faint">Leave a box empty to use the default shown in it. The Scout runs every morning at 6:00 India time.</p>
          <div><button className="ghost" type="submit">Save</button></div>
        </form>
      </details>
    </>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
