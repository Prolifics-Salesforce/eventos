import Link from "@/components/slot";
import { and, asc, count, desc, eq, gte, ilike, isNull, or } from "drizzle-orm";
import { getDb } from "@/db/client";
import { discovery, sysJournal, task, type DiscoveryStatus } from "@/db/schema";
import { addOutsideEventAction, dismissFindAction, runScoutAction, scoutSettingsAction } from "@/app/room-actions";
import { DEFAULT_FOCUS, DEFAULT_REGION, lastScoutRun, scoutEnabled, scoutRunInProgress } from "@/agents/scout";
import { Denied } from "@/components/denied";
import { LiveRefresh } from "@/components/live-refresh";
import { ago } from "@/lib/describe";
import { can, requirePrincipal } from "@/lib/session";
import { DEFAULT_TIMEZONE } from "@/lib/when";
import { getProperty } from "@/platform/properties";

export const dynamic = "force-dynamic";
/** "Search" runs the Scout after this page answers; a pass can take a few minutes. */
export const maxDuration = 300;

const KIND_LABEL: Record<string, string> = { official: "Official page", news: "News", social: "Social media", listing: "Event listing", other: "Web page" };
const dateText = (d: string | null) => (d ? new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`)) : "Date not known");
const SUGGESTIONS = ["Events in Hyderabad", "Healthcare and life sciences events", "Banking and fintech summits in Mumbai", "Government technology events in Delhi", "AI conferences in Bengaluru next month"];

/** What the Scout agent found on the web, each with where it read it. For admins. */
export default async function Scout({ searchParams }: { searchParams: Promise<{ notice?: string; ok?: string; show?: string; run?: string; q?: string }> }) {
  const me = await requirePrincipal();
  if (!can(me, "scout.review")) return <Denied title="Scout" />;
  const { notice, ok, show: asked, run: runParam, q: rawQ = "" } = await searchParams;
  const show: DiscoveryStatus = asked === "added" || asked === "dismissed" ? asked : "new";
  const q = rawQ.trim().slice(0, 80);
  const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
  const runId = runParam && /^[0-9a-f-]{36}$/i.test(runParam) ? runParam : null;
  const db = await getDb();
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = or(gte(discovery.startsOn, today), isNull(discovery.startsOn));
  const matching = q ? or(ilike(discovery.name, like), ilike(discovery.city, like), ilike(discovery.host, like), ilike(discovery.summary, like), ilike(discovery.venue, like)) : undefined;
  const [[thisRun], counts, last, busy, focus, region] = await Promise.all([
    runId ? db.select().from(task).where(and(eq(task.id, runId), eq(task.taskType, "agent_run"))) : [undefined],
    db.select({ status: discovery.status, n: count() }).from(discovery).where(upcoming).groupBy(discovery.status),
    lastScoutRun(db),
    scoutRunInProgress(db),
    getProperty(db, "scout:focus"),
    getProperty(db, "scout:region"),
  ]);
  const runPayload = thisRun?.payload as { ask?: string | null; goal?: string; summary?: string; error?: string; recorded?: number; merged?: number; searches?: number } | undefined;
  const runWorking = !!thisRun && (thisRun.state === "open" || thisRun.state === "in_progress");
  const [finds, steps] = await Promise.all([
    thisRun
      ? db.select().from(discovery).where(and(eq(discovery.runId, thisRun.id), matching)).orderBy(asc(discovery.startsOn)).limit(80)
      : db.select().from(discovery).where(and(eq(discovery.status, show), show === "new" ? upcoming : undefined, matching))
        .orderBy(show === "new" ? asc(discovery.startsOn) : desc(discovery.updatedAt)).limit(80),
    runWorking ? db.select({ body: sysJournal.body, kind: sysJournal.kind }).from(sysJournal).where(and(eq(sysJournal.tableName, "task"), eq(sysJournal.recordId, thisRun!.id))).orderBy(desc(sysJournal.id)).limit(6) : [],
  ]);
  const n = (s: DiscoveryStatus) => counts.find((c) => c.status === s)?.n ?? 0;
  const enabled = scoutEnabled();
  const searching = !!busy;
  const keep = (extra: string) => {
    const params = new URLSearchParams();
    if (thisRun) params.set("run", thisRun.id);
    else if (show !== "new") params.set("show", show);
    if (extra) params.set("q", extra);
    const s = params.toString();
    return `/scout${s ? `?${s}` : ""}`;
  };

  return (
    <>
      {(runWorking || (searching && !thisRun)) && <LiveRefresh every={4000} />}
      <div className="head">
        <div>
          <h1>Scout</h1>
          <p className="muted">The research agent searches the web every morning for events in {region || DEFAULT_REGION} worth sending people to, and shows where it read about each one. Ask it for something specific below. Add a find and it becomes an outside event with its own team room.</p>
        </div>
        <div className="actions"><Link className="button ghost" href="/rooms">Team rooms</Link></div>
      </div>
      {notice && <div className="notice">{notice}</div>}
      {ok && <div className="notice good">{ok}</div>}
      {!enabled && <div className="notice">The Scout searches the web through Claude. Add <code>ANTHROPIC_API_KEY</code> to the server's settings to switch it on.</div>}

      <form action={runScoutAction} className="scout-ask">
        <label className="grow">What should the Scout look for?
          <input name="ask" maxLength={500} placeholder="For example: events in Hyderabad in January, or BioAsia 2027" defaultValue={thisRun ? runPayload?.ask ?? "" : ""} disabled={!enabled || searching} />
        </label>
        <button className="primary" type="submit" disabled={!enabled || searching}>{searching ? "Searching…" : "Search the web"}</button>
        <p className="small faint wide">Leave it empty for a general search. A request is followed strictly: name a city and only events in that city come back. {SUGGESTIONS.map((s, i) => <span key={s}>{i ? " · " : "Try: "}<i>{s}</i></span>)}</p>
      </form>

      {thisRun ? (
        <div className={`run-card ${runWorking ? "working" : thisRun.state}`}>
          <div className="grow">
            <b>{runPayload?.ask ? `“${runPayload.ask}”` : runPayload?.goal ?? "Search"}</b>
            <span className="small muted">
              {runWorking ? <><span className="live-dot" />Searching now. Results appear below as soon as it finishes, usually in two to four minutes.</>
                : thisRun.state === "failed" ? `Stopped: ${runPayload?.error ?? "unknown reason"}`
                : `Finished ${ago(thisRun.closedAt ?? thisRun.updatedAt)}: ${runPayload?.searches ?? 0} web searches, ${finds.length} ${finds.length === 1 ? "event" : "events"} found.`}
            </span>
            {runWorking && steps.length > 0 && <ul className="run-steps">{steps.slice().reverse().map((s, i) => <li key={i}>{s.body.replace(/^web\.search → /, "Searched: ").replace(/^discovery\.record → /, "Recorded ")}</li>)}</ul>}
            {!runWorking && runPayload?.summary && <span className="small">{runPayload.summary}</span>}
          </div>
          <div className="actions">
            <Link className="button ghost" href={`/runs/${thisRun.id}`}>Every step</Link>
            <Link className="button ghost" href="/scout">All finds</Link>
          </div>
        </div>
      ) : searching ? (
        <div className="run-card working"><div className="grow"><b><span className="live-dot" />The Scout is searching the web now.</b><span className="small muted">This page fills in as soon as it finishes.</span></div><Link className="button ghost" href={`/scout?run=${busy!.id}`}>Follow it</Link></div>
      ) : last && (
        <p className="small muted">
          Last search {ago(new Date(last.at))}{last.ask ? ` for “${last.ask}”` : last.trigger === "daily" ? " (the morning run)" : ""}: {last.searches} web searches, {last.recorded} new {last.recorded === 1 ? "event" : "events"}{last.merged ? `, ${last.merged} already known` : ""}.{" "}
          <Link href={`/scout?run=${last.runId}`}>See its results</Link>
          {last.error ? <span style={{ color: "var(--rose)" }}> {last.error}</span> : null}
        </p>
      )}

      <div className="scout-bar">
        {!thisRun && (
          <nav className="tabs" aria-label="Finds">
            {(["new", "added", "dismissed"] as const).map((s) => (
              <Link key={s} href={s === "new" ? "/scout" : `/scout?show=${s}`} className={s === show ? "on" : ""}>{s === "new" ? "To review" : s === "added" ? "Added" : "Set aside"}{n(s) ? <small>{n(s)}</small> : null}</Link>
            ))}
          </nav>
        )}
        <form className="filter" action="/scout" method="get">
          {thisRun && <input type="hidden" name="run" value={thisRun.id} />}
          {!thisRun && show !== "new" && <input type="hidden" name="show" value={show} />}
          <input name="q" defaultValue={q} placeholder="Filter by name, city or host" aria-label="Filter the finds" />
          {q && <Link className="small" href={keep("")}>Clear</Link>}
        </form>
      </div>

      {finds.length === 0 ? (
        <div className="empty">{q ? `Nothing matches “${q}”.` : thisRun ? (runWorking ? "Nothing yet. The Scout is still searching." : "This search found nothing that matched.") : show === "new" ? (enabled ? "Nothing waiting. Ask the Scout for something above, or wait for the morning search." : "Nothing yet.") : "Nothing here."}</div>
      ) : (
        <div className="finds">
          {finds.map((f) => (
            <article key={f.id} className={`find ${f.imageUrl ? "with-pic" : ""}`}>
              {f.imageUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img className="find-pic" src={f.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
              )}
              <div className="find-body">
                <header>
                  <span className="date-tile"><small>{f.startsOn ? new Intl.DateTimeFormat("en-IN", { month: "short", timeZone: "UTC" }).format(new Date(`${f.startsOn}T00:00:00Z`)) : "?"}</small><b>{f.startsOn ? Number(f.startsOn.slice(8)) : "–"}</b></span>
                  <span className="grow">
                    <h3>{f.name}</h3>
                    <span className="small muted">{[f.host, f.city, f.venue].filter(Boolean).join(" · ")}</span>
                    <span className="small muted">{dateText(f.startsOn)}{f.endsOn && f.endsOn !== f.startsOn ? ` to ${dateText(f.endsOn)}` : ""}</span>
                  </span>
                  <span className="tags">
                    {f.status !== "new" && <span className={`pill ${f.status === "added" ? "live" : ""}`}>{f.status === "added" ? "added" : "set aside"}</span>}
                    {f.kind && <span className="pill">{f.kind}</span>}
                    <span className={`pill conf-${f.confidence ?? "medium"}`} title="How sure the Scout is of the date and place">{f.confidence ?? "medium"} confidence</span>
                    {f.seen > 1 && <span className="pill" title="Found again on later searches">seen {f.seen}×</span>}
                  </span>
                </header>
                {f.summary && <p>{f.summary}</p>}
                {f.why && <p className="why"><b>Why it matters:</b> {f.why}</p>}
                <details className="sources" open={f.status === "new"}>
                  <summary>Where the Scout read it <small>{f.sources.length} {f.sources.length === 1 ? "source" : "sources"}</small></summary>
                  <ol>
                    {f.url && !f.sources.some((s) => s.url === f.url) && <li><span className="pill official">Official page</span> <a href={f.url} target="_blank" rel="noopener noreferrer">{f.url}</a></li>}
                    {f.sources.map((s) => (
                      <li key={s.url}>
                        <span className={`pill ${s.kind}`}>{KIND_LABEL[s.kind] ?? s.kind}</span> <a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a>
                        <span className="host small faint">{hostOf(s.url)}</span>
                        {s.quote && <blockquote>“{s.quote}”</blockquote>}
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
                          {f.imageUrl && <input type="hidden" name="coverImageUrl" value={f.imageUrl} />}
                          <label className="wide">Name<input name="name" required defaultValue={f.name} maxLength={160} /></label>
                          <label>Hosted by<input name="hostName" defaultValue={f.host ?? ""} maxLength={160} /></label>
                          <label>Where<input name="venue" defaultValue={[f.venue, f.city].filter(Boolean).join(", ")} maxLength={200} /></label>
                          <label>Starts<input name="startsAt" type="datetime-local" required defaultValue={f.startsOn ? `${f.startsOn}T09:30` : ""} /></label>
                          <label>Ends<input name="endsAt" type="datetime-local" defaultValue={f.endsOn ? `${f.endsOn}T18:00` : f.startsOn ? `${f.startsOn}T18:00` : ""} /></label>
                          <label>Event's own page<input name="sourceUrl" type="url" defaultValue={f.url ?? f.sources[0]?.url ?? ""} /></label>
                          <label>Team budget, INR<input name="teamBudget" inputMode="numeric" placeholder="Optional" /></label>
                          <label className="wide">Notes for the team<textarea name="description" rows={3} defaultValue={[f.summary, f.why].filter(Boolean).join("\n\n")} maxLength={8000} /></label>
                          <div className="wide"><button className="primary" type="submit">Add and choose who goes</button>{f.imageUrl && <span className="small faint" style={{ marginLeft: 12 }}>The event's own banner will be used.</span>}</div>
                        </form>
                      </details>
                      <form action={dismissFindAction}><input type="hidden" name="discoveryId" value={f.id} /><button className="ghost" type="submit">Set aside</button></form>
                    </>
                  )}
                  {f.status === "added" && f.eventId && <Link className="button" href={`/rooms/${f.eventId}`}>Open the team room</Link>}
                  {f.status === "dismissed" && <form action={dismissFindAction}><input type="hidden" name="discoveryId" value={f.id} /><input type="hidden" name="restore" value="1" /><button className="ghost" type="submit">Bring back</button></form>}
                  <span className="small faint">Found {ago(f.createdAt)}</span>
                </footer>
              </div>
            </article>
          ))}
        </div>
      )}

      <details className="add section" style={{ marginTop: 28 }}>
        <summary>What the morning search looks for</summary>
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
