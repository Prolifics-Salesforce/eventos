import Link from "@/components/slot";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, or, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { discovery, event, eventMember, expense, lead, sysUser } from "@/db/schema";
import { addOutsideEventAction } from "@/app/room-actions";
import { Denied } from "@/components/denied";
import { Poster } from "@/components/poster";
import { countdown, initials } from "@/lib/describe";
import { money } from "@/lib/insights";
import { can, requirePrincipal } from "@/lib/session";
import { DEFAULT_TIMEZONE, formatWhen } from "@/lib/when";

/** Every event a team is going to, and outside events waiting for one. Members see only their own. */
export default async function Rooms({ searchParams }: { searchParams: Promise<{ notice?: string; ok?: string; past?: string }> }) {
  const me = await requirePrincipal();
  if (!can(me, "team.join") && !can(me, "team.manage")) return <Denied title="Team rooms" />;
  const { notice, ok, past } = await searchParams;
  const manages = can(me, "team.manage");
  const db = await getDb();
  const mine = await db.select({ eventId: eventMember.eventId }).from(eventMember).where(eq(eventMember.userId, me.id));
  const since = new Date(Date.now() - 2 * 86_400_000);
  const scope = manages
    ? or(eq(event.origin, "outside"), inArray(event.id, sql`(select event_id from event_member)`))
    : mine.length ? inArray(event.id, mine.map((m) => m.eventId)) : sql`false`;
  const timing = past ? sql`${event.startsAt} < ${since}` : or(gte(event.startsAt, since), gte(event.endsAt, since), sql`${event.startsAt} is null`);
  const events = await db.select().from(event).where(and(scope, timing)).orderBy(past ? desc(event.startsAt) : asc(event.startsAt)).limit(60);
  const ids = events.map((e) => e.id);
  const [members, spends, leads, [{ n: newFinds }]] = await Promise.all([
    ids.length ? db.select({ eventId: eventMember.eventId, name: sysUser.name, userId: eventMember.userId }).from(eventMember).innerJoin(sysUser, eq(sysUser.id, eventMember.userId)).where(inArray(eventMember.eventId, ids)) : [],
    ids.length ? db.select({ eventId: expense.eventId, total: sql<number>`coalesce(sum(${expense.amount}), 0)::int` }).from(expense).where(inArray(expense.eventId, ids)).groupBy(expense.eventId) : [],
    ids.length ? db.select({ eventId: lead.eventId, n: count() }).from(lead).where(inArray(lead.eventId, ids)).groupBy(lead.eventId) : [],
    can(me, "scout.review") ? db.select({ n: count() }).from(discovery).where(and(eq(discovery.status, "new"), isNotNull(discovery.startsOn))) : [{ n: 0 }],
  ]);
  const spentOn = (id: string) => spends.find((s) => s.eventId === id)?.total ?? 0;

  return (
    <>
      <div className="head">
        <div>
          <h1>Team rooms</h1>
          <p className="muted">{manages
            ? "Events your people are going to, ours or someone else's. Each has a room with the plan, the budget, a group chat and calls, open only to the team going."
            : "The events you have been sent to. Each room has the plan, the chat and calls, and where you add your expenses."}</p>
        </div>
        <div className="actions">
          {can(me, "scout.review") && <Link className="button" href="/scout">Scout finds{newFinds ? <span className="count">{newFinds}</span> : null}</Link>}
          <Link className="button ghost" href={past ? "/rooms" : "/rooms?past=1"}>{past ? "Coming up" : "Past"}</Link>
        </div>
      </div>
      {notice && <div className="notice">{notice}</div>}
      {ok && <div className="notice good">{ok}</div>}

      {manages && !past && (
        <details className="add section" open={events.length === 0}>
          <summary>+ Add an outside event</summary>
          <p className="small muted">An event someone else is putting on (a ministry, an industry body, a partner) that you want to send people to. It gets a room, not a registration page, and it never goes on the website.</p>
          <form action={addOutsideEventAction} className="grid-form">
            <label className="wide">Name<input name="name" required minLength={2} maxLength={160} placeholder="India AI Impact Summit" /></label>
            <label>Hosted by<input name="hostName" maxLength={160} placeholder="Ministry of Electronics and IT" /></label>
            <label>Where<input name="venue" maxLength={200} placeholder="Bharat Mandapam, New Delhi" /></label>
            <label>Starts<input name="startsAt" type="datetime-local" required /></label>
            <label>Ends<input name="endsAt" type="datetime-local" /></label>
            <label>Event's own page<input name="sourceUrl" type="url" placeholder="https://" /></label>
            <label>Team budget, INR<input name="teamBudget" inputMode="numeric" placeholder="150000" /></label>
            <label className="wide">Notes for the team<textarea name="description" rows={3} maxLength={8000} placeholder="Who will be there, what we want from it" /></label>
            <input type="hidden" name="timezone" value={DEFAULT_TIMEZONE} />
            <div className="wide"><button className="primary" type="submit">Add and choose who goes</button></div>
          </form>
        </details>
      )}

      {events.length === 0 ? (
        <div className="empty">{past ? "No past events yet." : manages ? "No team is going anywhere yet. Add an outside event above, or send a team to one of your own events from its room." : "You have not been sent to an event yet. When someone adds you to a team, the room appears here."}</div>
      ) : (
        <div className="room-cards">
          {events.map((e) => {
            const team = members.filter((m) => m.eventId === e.id);
            const spent = spentOn(e.id);
            const n = leads.find((l) => l.eventId === e.id)?.n ?? 0;
            return (
              <Link key={e.id} href={`/rooms/${e.id}`} className="room-card">
                <Poster event={e} size="mini" />
                <span className="what">
                  <b>{e.name}</b>
                  <span className="small muted">{e.hostName ? `${e.hostName} · ` : ""}{formatWhen(e.startsAt, e.timezone)}{e.venue ? ` · ${e.venue}` : ""}</span>
                  <span className="tags">
                    <span className="pill">{countdown(e.startsAt)}</span>
                    {e.origin === "outside" ? <span className="pill outside">outside event</span> : <span className="pill">our event</span>}
                    {team.some((t) => t.userId === me.id) && <span className="pill live">you're going</span>}
                  </span>
                </span>
                <span className="room-side">
                  <span className="faces">{team.slice(0, 5).map((t) => <span key={t.userId} className="avatar human" title={t.name}>{initials(t.name)}</span>)}{team.length > 5 && <span className="avatar">+{team.length - 5}</span>}{team.length === 0 && <span className="small faint">No team yet</span>}</span>
                  <span className="small muted">{e.teamBudget ? `${money(spent, e.currency)} of ${money(e.teamBudget, e.currency)}` : spent ? `${money(spent, e.currency)} spent` : ""}{n ? ` · ${n} ${n === 1 ? "lead" : "leads"}` : ""}</span>
                </span>
              </Link>
            );
          })}
        </div>
      )}
    </>
  );
}
