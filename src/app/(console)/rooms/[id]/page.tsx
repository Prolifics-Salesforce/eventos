import Link from "@/components/slot";
import { and, asc, desc, eq, notInArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { contact, event, eventMember, EXPENSE_CATEGORIES, expense, lead, planItem, roomMessage, sysUser } from "@/db/schema";
import {
  addExpenseAction, addMemberAction, addPlanAction, removeExpenseAction, removeMemberAction, removePlanAction, teamDetailsAction,
} from "@/app/room-actions";
import { captureLeadAction } from "@/app/actions";
import { Denied } from "@/components/denied";
import { Poster } from "@/components/poster";
import { RoomCall } from "@/components/room-call";
import { RoomChat, type ChatMessage } from "@/components/room-chat";
import { countdown, initials } from "@/lib/describe";
import { eventInsights, money } from "@/lib/insights";
import { can, requirePrincipal, roleLabel } from "@/lib/session";
import { formatWhen, isoToZonedLocal } from "@/lib/when";
import { loadPrincipal } from "@/platform/principal";
import { roomAccess } from "@/tools/rooms";

export const dynamic = "force-dynamic";

const CATEGORY_LABEL: Record<string, string> = { travel: "Travel", stay: "Stay", food: "Food", "local transport": "Local transport", registration: "Registration fees", booth: "Booth", gifts: "Gifts and giveaways", other: "Other" };

/** One page for everything about a team going to an event: plan, people, money, results, chat and calls. */
export default async function Room({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string; ok?: string; join?: string }> }) {
  const me = await requirePrincipal();
  const { id } = await params;
  const { notice, ok, join } = await searchParams;
  const db = await getDb();
  const access = /^[0-9a-f-]{36}$/i.test(id) ? await roomAccess(db, me, id) : null;
  if (!access) return <Denied title="Team room" />;
  const [e] = await db.select().from(event).where(eq(event.id, id));
  if (!e) return <Denied title="Team room" />;
  const manages = access === "manager";

  const [team, spends, plan, leads, chat, ins] = await Promise.all([
    db.select({ m: eventMember, name: sysUser.name, email: sysUser.email }).from(eventMember).innerJoin(sysUser, eq(sysUser.id, eventMember.userId)).where(eq(eventMember.eventId, id)).orderBy(asc(eventMember.addedAt)),
    db.select({ x: expense, name: sysUser.name }).from(expense).leftJoin(sysUser, eq(sysUser.id, expense.userId)).where(eq(expense.eventId, id)).orderBy(desc(expense.spentOn)),
    db.select().from(planItem).where(eq(planItem.eventId, id)).orderBy(asc(planItem.startsAt)),
    db.select({ l: lead, c: contact, by: sysUser.name }).from(lead).innerJoin(contact, eq(contact.id, lead.contactId)).leftJoin(sysUser, eq(sysUser.id, lead.capturedBy)).where(eq(lead.eventId, id)).orderBy(desc(lead.createdAt)),
    db.select({ id: roomMessage.id, kind: roomMessage.kind, body: roomMessage.body, at: roomMessage.at, authorId: roomMessage.authorId, author: sysUser.name })
      .from(roomMessage).leftJoin(sysUser, eq(sysUser.id, roomMessage.authorId)).where(eq(roomMessage.eventId, id)).orderBy(desc(roomMessage.id)).limit(100),
    eventInsights(db, id, e),
  ]);
  // People who could still be sent: active people on the team, except viewers, not already going.
  const candidates = manages
    ? await Promise.all((await db.select({ id: sysUser.id, name: sysUser.name }).from(sysUser)
      .where(and(eq(sysUser.kind, "human"), eq(sysUser.active, true), team.length ? notInArray(sysUser.id, team.map((t) => t.m.userId)) : undefined)).orderBy(asc(sysUser.name)))
      .map(async (u) => ({ ...u, who: await loadPrincipal(db, u.id) })))
      .then((all) => all.filter((u) => u.who?.permissions.has("team.join")).map((u) => ({ id: u.id, name: u.name, role: roleLabel(u.who!) })))
    : [];

  const cur = e.currency;
  const spent = spends.reduce((t, s) => t + s.x.amount, 0);
  const budget = e.teamBudget ?? 0;
  const left = budget - spent;
  const used = budget > 0 ? Math.min(100, Math.round((spent / budget) * 100)) : 0;
  const byCategory = EXPENSE_CATEGORIES.map((c) => ({ c, total: spends.filter((s) => s.x.category === c).reduce((t, s) => t + s.x.amount, 0) })).filter((r) => r.total > 0).sort((a, b) => b.total - a.total);
  const perPerson = (userId: string) => ({
    spent: spends.filter((s) => s.x.userId === userId).reduce((t, s) => t + s.x.amount, 0),
    leads: leads.filter((l) => l.l.capturedBy === userId).length,
    hot: leads.filter((l) => l.l.capturedBy === userId && l.l.band === "hot").length,
  });
  const pipeline = leads.reduce((t, l) => t + (l.l.pipelineValue ?? 0), 0);
  const costPerLead = leads.length && spent ? Math.round(spent / leads.length) : null;
  const zone = e.timezone;
  const dayKey = (d: Date) => new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: zone }).format(d);
  const clock = (d: Date) => new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: zone }).format(d);
  const days = [...new Set(plan.map((p) => dayKey(p.startsAt)))];
  const nameOf = (userId: string | null) => team.find((t) => t.m.userId === userId)?.name ?? "";
  const hidden = <input type="hidden" name="eventId" value={id} />;
  const initial: ChatMessage[] = chat.reverse().map((m) => ({ ...m, at: m.at.toISOString() }));
  const amGoing = team.some((t) => t.m.userId === me.id);
  const defaultPlanTime = isoToZonedLocal(e.startsAt, zone);

  return (
    <>
      <div className="head event-head">
        <Poster event={e} size="mini" />
        <div className="grow">
          <p className="kicker">{e.origin === "outside" ? "Outside event" : "Our event"}{e.hostName ? ` · hosted by ${e.hostName}` : ""}</p>
          <h1>{e.name}</h1>
          <p className="muted">
            <span className="pill">{countdown(e.startsAt)}</span>{" "}
            {formatWhen(e.startsAt, zone)}{e.endsAt ? ` to ${formatWhen(e.endsAt, zone)}` : ""}{e.venue ? `, ${e.venue}` : ""}
          </p>
        </div>
        <div className="actions">
          {e.sourceUrl && <a className="button ghost" href={e.sourceUrl} target="_blank" rel="noopener noreferrer">Event's own page</a>}
          {can(me, "event.read") && <Link className="button ghost" href={`/events/${id}`}>Event record</Link>}
        </div>
      </div>
      {notice && <div className="notice">{notice}</div>}
      {ok && <div className="notice good">{ok}</div>}

      <div className="stats">
        <div className="stat"><b>{team.length}</b><span>{team.length === 1 ? "person going" : "people going"}</span></div>
        <div className="stat"><b>{budget ? money(left, cur) : money(spent, cur)}</b><span>{budget ? (left >= 0 ? `left of ${money(budget, cur)}` : "over budget") : "spent so far"}</span></div>
        <div className="stat"><b>{leads.length}</b><span>people spoken to{ins.leads.hot ? `, ${ins.leads.hot} hot` : ""}</span></div>
        <div className="stat"><b>{pipeline ? money(pipeline, cur) : "–"}</b><span>pipeline from these leads</span></div>
        <div className="stat"><b>{money(costPerLead, cur)}</b><span>cost per lead</span></div>
      </div>

      <nav className="room-nav" aria-label="Parts of this room">
        <a href="#team">Team <small>{team.length}</small></a>
        {(e.teamRules || e.description) && <a href="#rules">Rules</a>}
        <a href="#plan">Plan <small>{plan.length || ""}</small></a>
        <a href="#money">Budget</a>
        <a href="#results">Who we met <small>{leads.length || ""}</small></a>
        <a href="#chat" className="only-narrow">Chat and call</a>
      </nav>

      <div className="room">
        <div className="room-main">
          {/* ───── team ───── */}
          <section className="section" id="team">
            <h2>The team <small>{manages ? "only these people, and admins, can open this room" : "who is going"}</small></h2>
            {team.length === 0 ? <div className="empty">No one is going yet.{manages ? " Add people below." : ""}</div> : (
              <div className="people">
                {team.map(({ m, name }) => {
                  const p = perPerson(m.userId);
                  return (
                    <div key={m.userId} className="person">
                      <span className="avatar human">{initials(name)}</span>
                      <span className="grow">
                        <b>{name}{m.userId === me.id ? " (you)" : ""}</b>{m.role === "lead" && <span className="pill live" style={{ marginLeft: 6 }}>leads the team</span>}
                        <span className="small muted">{m.duty ?? "No duty set"}</span>
                      </span>
                      <span className="small num">{money(p.spent, cur)} spent<br />{p.leads} {p.leads === 1 ? "lead" : "leads"}{p.hot ? `, ${p.hot} hot` : ""}</span>
                      {manages && (
                        <form action={removeMemberAction}>{hidden}<input type="hidden" name="userId" value={m.userId} /><button className="link" type="submit" title={`Take ${name} off the team`}>Remove</button></form>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {manages && (
              candidates.length ? (
                <form action={addMemberAction} className="row" style={{ marginTop: 14 }}>
                  {hidden}
                  <label>Send<select name="userId" required defaultValue="">
                    <option value="" disabled>Choose a person</option>
                    {candidates.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.role}){c.id === me.id ? ", you" : ""}</option>)}
                  </select></label>
                  <label>To<input name="duty" maxLength={160} placeholder="Meet the CIOs, run the booth" /></label>
                  <label style={{ flexBasis: 140 }}>As<select name="role" defaultValue="member"><option value="member">Member</option><option value="lead">Team lead</option></select></label>
                  <button type="submit" className="primary">Add</button>
                </form>
              ) : <p className="small faint">Everyone who can be sent is on the team. Viewers cannot be sent to events.</p>
            )}
          </section>

          {/* ───── rules and notes ───── */}
          {(e.teamRules || e.description) && (
            <section className="section" id="rules">
              <h2>Rules and notes <small>for everyone going</small></h2>
              {e.teamRules && <div className="note rules">{e.teamRules}</div>}
              {e.description && <div className="note">{e.description}</div>}
            </section>
          )}

          {/* ───── plan ───── */}
          <section className="section" id="plan">
            <h2>The plan <small>door to door, in {zone.replace("_", " ")} time</small></h2>
            {plan.length === 0 ? <div className="empty">Nothing planned yet. Add when the team leaves, travel, sessions to attend, meetings and the trip home.</div> : (
              <div className="plan">
                {days.map((d) => (
                  <div key={d} className="plan-day">
                    <h3>{d}</h3>
                    {plan.filter((p) => dayKey(p.startsAt) === d).map((p) => (
                      <div key={p.id} className="plan-row">
                        <time>{clock(p.startsAt)}</time>
                        <span className="grow"><b>{p.title}</b>{(p.place || p.userId) && <span className="small muted">{[p.place, p.userId ? `for ${nameOf(p.userId) || "one person"}` : ""].filter(Boolean).join(" · ")}</span>}</span>
                        <form action={removePlanAction}>{hidden}<input type="hidden" name="planItemId" value={p.id} /><button className="link" type="submit">Remove</button></form>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
            <details className="add">
              <summary>+ Add to the plan</summary>
              <form action={addPlanAction} className="row">
                {hidden}<input type="hidden" name="timezone" value={zone} />
                <label style={{ flexBasis: 200 }}>When<input name="startsAt" type="datetime-local" required defaultValue={defaultPlanTime} /></label>
                <label>What<input name="title" required minLength={2} maxLength={200} placeholder="Flight 6E 2134 to Delhi" /></label>
                <label>Where<input name="place" maxLength={200} placeholder="Terminal 1" /></label>
                {team.length > 0 && <label style={{ flexBasis: 160 }}>For<select name="userId" defaultValue=""><option value="">Everyone</option>{team.map((t) => <option key={t.m.userId} value={t.m.userId}>{t.name}</option>)}</select></label>}
                <button type="submit" className="ghost">Add</button>
              </form>
            </details>
          </section>

          {/* ───── money ───── */}
          <section className="section" id="money">
            <h2>Budget and expenses <small>{budget ? `${used}% used` : "no budget set"}</small></h2>
            {budget > 0 && <div className={`meter ${left < 0 ? "over" : used > 80 ? "warn" : ""}`} aria-label={`${used}% of the budget used`}><i style={{ width: `${used}%` }} /></div>}
            <p className="small muted">{money(spent, cur)} spent{budget ? ` of ${money(budget, cur)}` : ""}{budget ? (left >= 0 ? `, ${money(left, cur)} left.` : `, ${money(-left, cur)} over.`) : "."}</p>
            {byCategory.length > 0 && <div className="chips">{byCategory.map((r) => <span key={r.c} className="chip">{CATEGORY_LABEL[r.c]} <b>{money(r.total, cur)}</b></span>)}</div>}
            {(amGoing || manages) && (
              <form action={addExpenseAction} className="row" style={{ marginTop: 12 }}>
                {hidden}
                <label style={{ flexBasis: 120 }}>Amount, {cur}<input name="amount" inputMode="numeric" required placeholder="4500" /></label>
                <label style={{ flexBasis: 160 }}>For<select name="category" defaultValue="travel">{EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</select></label>
                <label>Note<input name="note" maxLength={300} placeholder="Cab from the airport" /></label>
                <label style={{ flexBasis: 150 }}>On<input name="spentOn" type="date" /></label>
                {manages && team.length > 0 && <label style={{ flexBasis: 160 }}>Spent by<select name="userId" defaultValue={amGoing ? me.id : team[0].m.userId}>{team.map((t) => <option key={t.m.userId} value={t.m.userId}>{t.name}</option>)}</select></label>}
                <button type="submit" className="ghost">Add expense</button>
              </form>
            )}
            {spends.length > 0 && (
              <table style={{ marginTop: 12 }}>
                <thead><tr><th>When</th><th>Who</th><th>For</th><th className="num">Amount</th><th></th></tr></thead>
                <tbody>
                  {spends.slice(0, 40).map(({ x, name }) => (
                    <tr key={x.id}>
                      <td className="small">{new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: zone }).format(x.spentOn)}</td>
                      <td>{name}</td>
                      <td>{CATEGORY_LABEL[x.category]}{x.note ? <span className="sub">{x.note}</span> : null}</td>
                      <td className="num">{money(x.amount, cur)}</td>
                      <td>{(manages || x.userId === me.id) && <form action={removeExpenseAction}>{hidden}<input type="hidden" name="expenseId" value={x.id} /><button className="link" type="submit">Remove</button></form>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {manages && (
              <details className="add">
                <summary>Set the budget and rules</summary>
                <form action={teamDetailsAction} className="stack">
                  {hidden}
                  <label>Total budget for the team, {cur}<input name="teamBudget" inputMode="numeric" defaultValue={e.teamBudget ?? ""} placeholder="150000" /></label>
                  <label>Ground rules<textarea name="teamRules" rows={4} maxLength={8000} defaultValue={e.teamRules ?? ""} placeholder={"Formal dress on day one.\nPost every conversation as a lead the same day.\nNo pricing commitments without sales approval."} /></label>
                  <div><button type="submit" className="ghost">Save</button></div>
                </form>
              </details>
            )}
          </section>

          {/* ───── results ───── */}
          <section className="section" id="results">
            <h2>Who we met <small>{leads.length} {leads.length === 1 ? "conversation" : "conversations"}{ins.leads.hot ? `, ${ins.leads.hot} hot, ${ins.leads.warm} warm` : ""}</small></h2>
            {can(me, "lead.write") && can(me, "contact.write") && (
              <details className="add" open={leads.length === 0 && amGoing}>
                <summary>+ Log a conversation</summary>
                <form action={captureLeadAction} className="row">
                  {hidden}<input type="hidden" name="returnTo" value={`/rooms/${id}`} />
                  <label>First name<input name="firstName" required maxLength={80} /></label>
                  <label>Last name<input name="lastName" maxLength={80} /></label>
                  <label>Email<input name="email" type="email" required /></label>
                  <label className="wide">What you talked about<textarea name="notes" rows={2} maxLength={4000} placeholder="Head of data at a private bank. Moving to Azure next quarter, wants a call." /></label>
                  <button type="submit" className="ghost">Save the lead</button>
                </form>
              </details>
            )}
            {leads.length === 0 ? <p className="small faint">Every person the team speaks to and logs here becomes a lead: scored, followed up and counted in Insights, the same as at our own events.</p> : (
              <table>
                <thead><tr><th>Person</th><th>Met by</th><th>Chance</th><th className="num">Worth</th></tr></thead>
                <tbody>
                  {leads.slice(0, 30).map(({ l, c, by }) => (
                    <tr key={l.id}>
                      <td>{c.firstName} {c.lastName ?? ""}{c.title ? <span className="sub">{c.title}</span> : null}{l.notes ? <span className="sub">{l.notes.slice(0, 120)}</span> : null}</td>
                      <td className="small">{by ?? ""}</td>
                      <td>{l.band ? <span className={`pill ${l.band}`}>{l.band}{l.score != null ? ` ${l.score}` : ""}</span> : <span className="small faint">not scored</span>}</td>
                      <td className="num">{l.pipelineValue ? money(l.pipelineValue, cur) : "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {leads.length > 30 && can(me, "event.read") && <p className="small"><Link href={`/events/${id}?tab=leads`}>All {leads.length} leads</Link></p>}
          </section>
        </div>

        <aside className="room-side-col">
          <section className="section call-box">
            <h2>Call</h2>
            <RoomCall eventId={id} autoJoin={join === "voice" || join === "video" ? join : undefined} />
          </section>
          <section className="section chat-box" id="chat">
            <h2>Team chat</h2>
            <RoomChat eventId={id} me={me.id} initial={initial} />
          </section>
        </aside>
      </div>
    </>
  );
}
