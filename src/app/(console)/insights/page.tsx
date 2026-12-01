import Link from "@/components/slot";
import { asc, desc, eq, ne } from "drizzle-orm";
import { getDb } from "@/db/client";
import { contact, event, lead, LEAD_STAGES, sysUser, type LeadStage } from "@/db/schema";
import { Denied } from "@/components/denied";
import { initials } from "@/lib/describe";
import { insightsFor, money } from "@/lib/insights";
import { STAGE_LABEL } from "@/lib/leads";
import { can, requirePrincipal } from "@/lib/session";
import { DEFAULT_CURRENCY } from "@/lib/when";

export const dynamic = "force-dynamic";

const DAY = 86_400_000;
const OPEN: LeadStage[] = ["new", "contacted", "meeting", "proposal"];

/**
 * What the events produced. The outcome that matters is leads, so this page follows them:
 * how many came from each event, where each one stands, who owns it and what it is worth.
 */
export default async function Insights({ searchParams }: { searchParams: Promise<{ event?: string; who?: string }> }) {
  const me = await requirePrincipal();
  if (!can(me, "insights.read")) return <Denied title="Insights" />;
  const { event: onlyEvent, who } = await searchParams;
  const db = await getDb();
  const [events, allLeads] = await Promise.all([
    db.select().from(event).where(ne(event.status, "archived")).orderBy(asc(event.startsAt)),
    db.select({ l: lead, first: contact.firstName, last: contact.lastName, title: contact.title, eventName: event.name, owner: sysUser.name })
      .from(lead).innerJoin(contact, eq(contact.id, lead.contactId)).innerJoin(event, eq(event.id, lead.eventId))
      .leftJoin(sysUser, eq(sysUser.id, lead.ownerId)).orderBy(desc(lead.createdAt)).limit(1000),
  ]);
  const figures = await insightsFor(db, events);
  const rows = events.map((e) => ({ e, i: figures.get(e.id)! }));
  const currency = rows[0]?.i.currency ?? DEFAULT_CURRENCY;
  const now = Date.now();

  const mine = who === "me";
  const leads = allLeads.filter((x) => (!onlyEvent || x.l.eventId === onlyEvent) && (!mine || (x.l.ownerId ?? x.l.capturedBy) === me.id));
  const inStage = (s: LeadStage) => leads.filter((x) => x.l.stage === s);
  const worth = (list: typeof leads) => list.reduce((t, x) => t + (x.l.pipelineValue ?? 0), 0);
  const open = leads.filter((x) => OPEN.includes(x.l.stage));
  const won = inStage("won"), lost = inStage("lost");
  const decided = won.length + lost.length;
  const scope = onlyEvent ? rows.filter((r) => r.e.id === onlyEvent) : rows;
  const cost = scope.reduce((t, r) => t + r.i.money.cost, 0);
  const attended = scope.reduce((t, r) => t + r.i.funnel.attended, 0), registered = scope.reduce((t, r) => t + r.i.funnel.registered, 0);
  const overdue = open.filter((x) => x.l.nextStepAt && x.l.nextStepAt.getTime() < now);
  const stale = open.filter((x) => x.l.stage === "new" && now - x.l.createdAt.getTime() > 3 * DAY);
  const attention = [...new Map([...overdue, ...stale].map((x) => [x.l.id, x])).values()].slice(0, 8);
  // How far leads get: of everything captured, the share that reached each step (a won lead passed every step before it).
  const reached = (i: number) => leads.filter((x) => x.l.stage !== "lost" && LEAD_STAGES.indexOf(x.l.stage) >= i).length;
  const people = [...new Map(leads.map((x) => [x.l.ownerId ?? x.l.capturedBy ?? "", x.owner ?? "Unassigned"])).entries()].map(([id, name]) => {
    const own = leads.filter((x) => (x.l.ownerId ?? x.l.capturedBy ?? "") === id);
    return { id, name, total: own.length, hot: own.filter((x) => x.l.band === "hot").length, won: own.filter((x) => x.l.stage === "won").length, open: own.filter((x) => OPEN.includes(x.l.stage)).length, pipeline: worth(own.filter((x) => x.l.stage !== "lost")) };
  }).sort((a, b) => b.pipeline - a.pipeline || b.total - a.total).slice(0, 8);
  const topLeads = Math.max(1, ...rows.map((r) => r.i.leads.total));
  const link = (p: { event?: string | null; who?: string | null }) => {
    const q = new URLSearchParams();
    const ev = p.event === undefined ? onlyEvent : p.event, w = p.who === undefined ? who : p.who;
    if (ev) q.set("event", ev);
    if (w) q.set("who", w);
    const s = q.toString();
    return `/insights${s ? `?${s}` : ""}`;
  };
  const daysIn = (x: (typeof leads)[number]) => Math.max(0, Math.floor((now - (x.l.stageAt ?? x.l.createdAt).getTime()) / DAY));

  return (
    <div className="ix">
      <div className="head">
        <div><h1>Insights</h1><p className="muted">What your events produced: every lead, where it stands, who owns it and what it is worth.</p></div>
        <form className="ix-filter" method="get">
          <select name="event" defaultValue={onlyEvent ?? ""} aria-label="Event"><option value="">All events</option>{events.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
          <select name="who" defaultValue={who ?? ""} aria-label="Whose leads"><option value="">Everyone's leads</option><option value="me">Only mine</option></select>
          <button type="submit" className="ghost">Show</button>
          {(onlyEvent || who) && <Link className="small" href="/insights">Clear</Link>}
        </form>
      </div>

      <div className="ix-kpis">
        <div className="ix-kpi lead"><small>Leads captured</small><b>{leads.length}</b><span>{leads.filter((x) => x.l.band === "hot").length} hot · {leads.filter((x) => x.l.band === "warm").length} warm</span></div>
        <div className="ix-kpi"><small>Open pipeline</small><b>{worth(open) ? money(worth(open), currency) : "–"}</b><span>{open.length} still in play</span></div>
        <div className="ix-kpi good"><small>Won</small><b>{worth(won) ? money(worth(won), currency) : won.length}</b><span>{won.length} {won.length === 1 ? "deal" : "deals"}{decided ? ` · ${Math.round((won.length / decided) * 100)}% of those decided` : ""}</span></div>
        <div className="ix-kpi"><small>Cost of the events</small><b>{money(cost || null, currency)}</b><span>{leads.length && cost ? `${money(Math.round(cost / leads.length), currency)} a lead` : "no cost entered"}</span></div>
        <div className="ix-kpi"><small>Return</small><b>{cost > 0 && worth(leads.filter((x) => x.l.stage !== "lost")) > 0 ? `${Math.round((worth(leads.filter((x) => x.l.stage !== "lost")) / cost) * 10) / 10}×` : "–"}</b><span>pipeline for each {currency} spent</span></div>
        <div className="ix-kpi"><small>Attendance</small><b>{attended}<em> of {registered}</em></b><span>{registered ? `${Math.round((attended / registered) * 100)}% showed up` : "no registrations"}</span></div>
      </div>

      {/* ───── pipeline board ───── */}
      <section className="section">
        <h2>Lead pipeline <small>each lead has one owner; open one to see its whole journey</small></h2>
        {leads.length === 0 ? <div className="empty">No leads yet. They appear here the moment someone captures one at an event, on the stand or in a team room.</div> : (
          <div className="ix-board">
            {(["new", "contacted", "meeting", "proposal", "won"] as LeadStage[]).map((s) => {
              const list = inStage(s);
              return (
                <div key={s} className={`ix-col ${s}`}>
                  <header><b>{STAGE_LABEL[s]}</b><span>{list.length}</span></header>
                  <p className="ix-colsum">{worth(list) ? money(worth(list), currency) : "no value yet"}</p>
                  {list.slice(0, 7).map((x) => {
                    const late = x.l.nextStepAt && x.l.nextStepAt.getTime() < now && OPEN.includes(x.l.stage);
                    return (
                      <Link key={x.l.id} href={`/leads/${x.l.id}`} className={`ix-lead ${x.l.band ?? ""}`}>
                        <b>{x.first} {x.last ?? ""}</b>
                        <span className="small muted">{x.title ?? x.eventName}</span>
                        <span className="ix-lead-foot">
                          {x.l.pipelineValue ? <em>{money(x.l.pipelineValue, currency)}</em> : x.l.band ? <em className={x.l.band}>{x.l.band}</em> : <em className="none">not scored</em>}
                          <span className={late ? "late" : ""}>{late ? "overdue" : `${daysIn(x)}d`}</span>
                          <span className="avatar human" title={x.owner ?? "Unassigned"}>{initials(x.owner ?? "?")}</span>
                        </span>
                      </Link>
                    );
                  })}
                  {list.length > 7 && <p className="small faint">and {list.length - 7} more</p>}
                  {list.length === 0 && <p className="small faint ix-none">None</p>}
                </div>
              );
            })}
          </div>
        )}
        {lost.length > 0 && <p className="small muted">{lost.length} {lost.length === 1 ? "lead was" : "leads were"} lost{worth(lost) ? `, worth ${money(worth(lost), currency)}` : ""}.</p>}
      </section>

      <div className="cols">
        <section className="section">
          <h2>How far leads get <small>of every lead captured</small></h2>
          <div className="funnel">
            {(["new", "contacted", "meeting", "proposal", "won"] as LeadStage[]).map((s, i) => {
              const n = i === 0 ? leads.length : reached(i);
              return <div key={s}><span className="muted">{i === 0 ? "Captured" : STAGE_LABEL[s]}</span><span className={`bar ${i > 0 ? "mint" : ""}`}><i style={{ width: `${leads.length ? (n / leads.length) * 100 : 0}%` }} /></span><b>{n}{leads.length && i > 0 ? <em className="ix-pct"> {Math.round((n / leads.length) * 100)}%</em> : null}</b></div>;
            })}
          </div>
          <h2 style={{ marginTop: 28 }}>Needs attention <small>{attention.length === 0 ? "nothing overdue" : "overdue, or new and untouched for three days"}</small></h2>
          {attention.length === 0 ? <div className="notice quiet">Every open lead has been touched recently and no next step is overdue.</div> : (
            <div className="feed">{attention.map((x) => (
              <Link key={x.l.id} href={`/leads/${x.l.id}`} style={{ alignItems: "center", color: "var(--ink)" }}>
                <span className="avatar human">{initials(x.owner ?? "?")}</span>
                <span><b>{x.first} {x.last ?? ""}</b><span className="small muted" style={{ display: "block" }}>{x.l.nextStepAt && x.l.nextStepAt.getTime() < now ? `Overdue: ${x.l.nextStep ?? "next step"}` : `New for ${Math.floor((now - x.l.createdAt.getTime()) / DAY)} days, nobody has followed up`} · {x.owner ?? "no owner"}</span></span>
                <time>{STAGE_LABEL[x.l.stage]}</time>
              </Link>
            ))}</div>
          )}
        </section>
        <section className="section">
          <h2>Who is bringing it in <small>by lead owner</small></h2>
          {people.length === 0 ? <div className="empty">No leads yet.</div> : (
            <div className="ix-people">
              {people.map((p, i) => (
                <div key={p.id || i}>
                  <span className="ix-rank">{i + 1}</span>
                  <span className="avatar human">{initials(p.name)}</span>
                  <span className="grow"><b>{p.name}</b><span className="small muted">{p.total} {p.total === 1 ? "lead" : "leads"} · {p.hot} hot · {p.open} open · {p.won} won</span></span>
                  <b className="ix-money">{p.pipeline ? money(p.pipeline, currency) : "–"}</b>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* ───── by event ───── */}
      <section className="section">
        <h2>Event by event <small>what each one cost and what came out of it</small></h2>
        {rows.length === 0 ? <div className="empty">No events yet.</div> : (
          <table className="ix-table">
            <thead><tr><th>Event</th><th>Leads</th><th className="num">Won</th><th className="num">Registered</th><th className="num">Show rate</th><th className="num">Cost</th><th className="num">Per lead</th><th className="num">Pipeline</th><th className="num">Return</th></tr></thead>
            <tbody>{rows.map(({ e, i }) => {
              const evLeads = allLeads.filter((x) => x.l.eventId === e.id);
              return (
                <tr key={e.id} className={onlyEvent === e.id ? "on" : ""}>
                  <td><Link href={`/events/${e.id}?tab=insights`}>{e.name}</Link><span className="sub">{e.origin === "outside" ? "outside event" : e.kind}, {e.status}</span></td>
                  <td><Link href={link({ event: e.id })} className="ix-bar" title="Show only this event's leads"><i style={{ width: `${(i.leads.total / topLeads) * 100}%` }} /><b>{i.leads.total}</b>{i.leads.hot ? <em>{i.leads.hot} hot</em> : null}</Link></td>
                  <td className="num">{evLeads.filter((x) => x.l.stage === "won").length || "–"}</td>
                  <td className="num">{e.origin === "outside" ? "–" : i.funnel.registered}</td>
                  <td className="num">{i.showRate != null ? `${i.showRate}%` : "–"}</td>
                  <td className="num">{money(i.money.cost || null, i.currency)}</td>
                  <td className="num">{money(i.money.costPerLead, i.currency)}</td>
                  <td className="num">{i.money.pipeline ? money(i.money.pipeline, i.currency) : "–"}</td>
                  <td className="num">{i.money.pipelinePerUnitSpent != null ? <b className={i.money.pipelinePerUnitSpent >= 1 ? "good" : ""}>{i.money.pipelinePerUnitSpent}×</b> : "–"}</td>
                </tr>
              );
            })}</tbody>
          </table>
        )}
        <p className="small faint" style={{ marginTop: 14 }}>Cost uses actual figures where entered, planned figures otherwise, plus approved and waiting team expenses. Worth is what the lead's owner recorded; nothing here is estimated by an agent.</p>
      </section>
    </div>
  );
}
