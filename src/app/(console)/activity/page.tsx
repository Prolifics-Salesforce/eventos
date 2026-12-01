import Link from "@/components/slot";
import { and, count, desc, eq, gte, inArray, ne, notLike } from "drizzle-orm";
import { getDb } from "@/db/client";
import { can, requirePrincipal } from "@/lib/session";
import { Denied } from "@/components/denied";
import { syncHubSpotAction } from "@/app/actions";
import { sysAudit, sysOutbox, sysUser } from "@/db/schema";
import { initials, sentence } from "@/lib/describe";
import { DEFAULT_TIMEZONE } from "@/lib/when";
import { hubspotEnabled, hubspotStatus } from "@/platform/hubspot";

const fmt = (d: Date) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: DEFAULT_TIMEZONE }).format(d);

/**
 * Everything done in the instance. The website sync with HubSpot runs every minute and would drown the rest,
 * so it has a view of its own: its history, whether it is healthy, and the one button that runs it by hand.
 */
export default async function Activity({ searchParams }: { searchParams: Promise<{ view?: string; notice?: string; ok?: string }> }) {
  const me = await requirePrincipal();
  if (!can(me, "audit.read")) return <Denied title="Activity" />;
  const { view, notice, ok } = await searchParams;
  const hub = view === "hubspot";
  const db = await getDb();
  const tabs = (
    <nav className="tabs" aria-label="Views">
      <Link href="/activity" className={hub ? "" : "on"}>Everything</Link>
      <Link href="/activity?view=hubspot" className={hub ? "on" : ""}>HubSpot</Link>
    </nav>
  );
  const head = <div className="head"><div><h1>Activity</h1><p className="muted">Everything done in this instance, by people, by agents and by automatic rules. Nothing here can be edited.</p></div></div>;

  if (hub) {
    const dayAgo = new Date(Date.now() - 86_400_000);
    const [status, syncs, changes, [{ n: today }]] = await Promise.all([
      hubspotStatus(db),
      // Only syncs that changed something or failed: the many that found everything in step are counted, not listed.
      db.select().from(sysAudit).where(eq(sysAudit.tool, "hubspot.sync_report")).orderBy(desc(sysAudit.id)).limit(300),
      db.select({ a: sysAudit }).from(sysAudit).where(and(inArray(sysAudit.tool, ["hubspot.import_row", "hubspot.apply_row"]), eq(sysAudit.status, "ok"))).orderBy(desc(sysAudit.id)).limit(30),
      db.select({ n: count() }).from(sysAudit).where(and(eq(sysAudit.tool, "hubspot.sync_report"), gte(sysAudit.at, dayAgo))),
    ]);
    const num = (i: Record<string, unknown>, k: string) => Number(i[k] ?? 0);
    const worth = syncs.filter((s) => {
      const i = (s.input ?? {}) as Record<string, unknown>;
      return i.error || num(i, "created") + num(i, "updated") + num(i, "pushed") + num(i, "removed") + num(i, "unlisted") > 0;
    }).slice(0, 40);
    const enabled = hubspotEnabled();
    return (
      <>
        {head}
        {tabs}
        {notice && <div className="notice">{notice}</div>}
        {ok && <div className="notice good">{ok}</div>}
        <div className="hub-card">
          <div className="grow">
            <b>{!enabled ? "HubSpot is not connected" : status.lastError ? "The last sync had a problem" : "In step with the Prolifics website"}</b>
            <span className="small muted">
              {!enabled ? "Set HUBSPOT_SERVICE_KEY on the server to keep events in step with the website."
                : `Events are kept in step with the HubSpot “Happenings” table on their own, about once a minute. ${status.lastSync ? `Last sync ${fmt(new Date(status.lastSync))}.` : "No sync has run yet."} ${today} ${today === 1 ? "sync" : "syncs"} in the last day.`}
            </span>
            {status.lastError && <span className="small" style={{ color: "var(--rose)" }}>{fmt(new Date(status.lastError.at))}: {status.lastError.message}</span>}
          </div>
          {enabled && can(me, "integration.sync") && <form action={syncHubSpotAction}><button type="submit" className="primary">Sync with HubSpot now</button></form>}
        </div>
        <div className="cols">
          <section className="section">
            <h2>Syncs that changed something <small>the rest found nothing to do</small></h2>
            {worth.length === 0 ? <div className="empty">No sync has needed to change anything yet.</div> : (
              <div className="feed">{worth.map((a) => (
                <div key={a.id}>
                  <span className="avatar service">HS</span>
                  <span>{sentence(a.tool, a.input, a.status).replace(/^s/, "S").replace(/^c/, "C")}{a.error && <span className="small muted" style={{ display: "block" }}>{a.error.slice(0, 160)}</span>}</span>
                  <time>{fmt(a.at)}</time>
                </div>
              ))}</div>
            )}
          </section>
          <section className="section">
            <h2>Events that came from HubSpot <small>created or updated there</small></h2>
            {changes.length === 0 ? <div className="empty">Nothing has come in from HubSpot yet.</div> : (
              <div className="feed">{changes.map(({ a }) => (
                <div key={a.id}><span className="avatar service">HS</span><span>{sentence(a.tool, a.input, a.status).replace(/^c/, "C").replace(/^u/, "U")}</span><time>{fmt(a.at)}</time></div>
              ))}</div>
            )}
          </section>
        </div>
      </>
    );
  }

  const [calls, messages] = await Promise.all([
    // The website sync is left out here; it has its own view.
    db.select({ a: sysAudit, actor: sysUser.name }).from(sysAudit).leftJoin(sysUser, eq(sysUser.id, sysAudit.actorId))
      .where(and(notLike(sysAudit.tool, "hubspot.%"), ne(sysAudit.tool, "room.announce"))).orderBy(desc(sysAudit.id)).limit(150),
    db.select().from(sysOutbox).orderBy(desc(sysOutbox.createdAt)).limit(20),
  ]);
  return (
    <>
      {head}
      {tabs}
      <div className="cols">
        <section className="section">
          <h2>Ledger <small>latest {calls.length}</small></h2>
          {calls.length === 0 ? <div className="empty">Nothing has happened yet.</div> : (
            <div className="feed">{calls.map(({ a, actor }) => (
              <div key={a.id}>
                <span className={`avatar ${a.actorKind}`}>{initials(actor ?? "?")}</span>
                <span>
                  <span className={`who ${a.actorKind}`}>{actor ?? "Unknown"}</span> {sentence(a.tool, a.input, a.status)}
                  {a.status !== "ok" && <> <span className={`pill ${a.status}`}>{a.status === "held" ? "waiting for approval" : a.status}</span></>}
                  {a.error && a.status !== "held" && <span className="small muted" style={{ display: "block" }}>{a.error.slice(0, 160)}</span>}
                </span>
                <time>{fmt(a.at)}</time>
              </div>
            ))}</div>
          )}
        </section>
        <section className="section">
          <h2>Messages <small>latest {messages.length}</small></h2>
          {messages.length === 0 ? <div className="empty">No messages yet.</div> : (
            <div className="feed">{messages.map((m) => (
              <div key={m.id}><span><span style={{ fontWeight: 500 }}>{m.subject ?? "WhatsApp message"}</span><span className="small muted" style={{ display: "block" }}>{m.recipient}, {fmt(m.createdAt)}</span></span><span className={`pill ${m.status}`} style={{ marginLeft: "auto" }}>{m.status}</span></div>
            ))}</div>
          )}
        </section>
      </div>
    </>
  );
}
