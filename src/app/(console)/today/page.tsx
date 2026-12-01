import Link from "@/components/slot";
import { and, asc, count, desc, eq, gte, inArray, ne, notInArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { discovery, event, eventMember, registration, sysAudit, sysUser, task } from "@/db/schema";
import { Intent } from "@/components/intent";
import { taskStateAction } from "@/app/actions";
import { formatWhen } from "@/lib/when";
import { ago, countdown, initials, sentence } from "@/lib/describe";
import { can, requirePrincipal } from "@/lib/session";
import { DEFAULT_TIMEZONE } from "@/lib/when";
import { Denied } from "@/components/denied";


const DAY = 86_400_000;

export default async function Today() {
  const me = await requirePrincipal();
  if (!can(me, "event.read")) return <Denied title="Today" />;
  const decides = can(me, "approval.decide"), seesLedger = can(me, "audit.read");
  const db = await getDb();
  const [events, approvals, ledger, runs, [{ n: waiting }]] = await Promise.all([
    db.select({ e: event, guests: count(registration.id) }).from(event).leftJoin(registration, eq(registration.eventId, event.id))
      .where(ne(event.status, "archived")).groupBy(event.id).orderBy(asc(event.startsAt)),
    // What a person's role does not let them see is not read at all.
    db.select({ t: task, by: sysUser.name }).from(task).leftJoin(sysUser, eq(sysUser.id, task.createdBy))
      .where(and(eq(task.taskType, "approval"), eq(task.state, "awaiting_approval"))).orderBy(desc(task.createdAt)).limit(decides ? 3 : 0),
    db.select({ a: sysAudit, name: sysUser.name }).from(sysAudit).leftJoin(sysUser, eq(sysUser.id, sysAudit.actorId))
      .where(and(inArray(sysAudit.status, ["ok", "held"]), inArray(sysAudit.actorKind, ["agent", "service"]))).orderBy(desc(sysAudit.id)).limit(seesLedger ? 60 : 0),
    db.select().from(task).where(and(eq(task.taskType, "agent_run"), inArray(task.state, ["open", "in_progress"]))),
    db.select({ n: count() }).from(task).where(and(eq(task.taskType, "approval"), eq(task.state, "awaiting_approval"))),
  ]);
  // To-dos and lead follow-ups that are mine to do, soonest first.
  const mine = await db.select({ t: task, eventName: event.name }).from(task).leftJoin(event, eq(event.id, task.eventId))
    .where(and(eq(task.taskType, "task"), eq(task.assignedTo, me.id), notInArray(task.state, ["done", "cancelled"]))).orderBy(asc(task.dueAt)).limit(12);
  const now = Date.now();
  // Events I have been sent to, from yesterday on, and (for admins) what the Scout found that nobody has looked at.
  const [going, [{ n: finds }]] = await Promise.all([
    db.select({ e: event, duty: eventMember.duty }).from(eventMember).innerJoin(event, eq(event.id, eventMember.eventId))
      .where(and(eq(eventMember.userId, me.id), gte(event.startsAt, new Date(now - 86_400_000)))).orderBy(asc(event.startsAt)).limit(4),
    can(me, "scout.review") ? db.select({ n: count() }).from(discovery).where(and(eq(discovery.status, "new"), gte(discovery.startsOn, new Date(now).toISOString().slice(0, 10)))) : [{ n: 0 }],
  ]);
  // Fold repeats ("System sent a confirmation" twelve times) into one line with a count.
  const feed: { key: number; kind: string; name: string; text: string; at: Date; times: number }[] = [];
  for (const { a, name } of ledger) {
    const text = sentence(a.tool, a.input, a.status);
    const same = feed.find((f) => f.name === name && f.text === text);
    if (same) same.times++;
    else if (feed.length < 8) feed.push({ key: a.id, kind: a.actorKind, name: name ?? "?", text, at: a.at, times: 1 });
  }
  const live = events.filter((x) => x.e.status === "live").length;

  // The season: from a week ago to the furthest event, at least six weeks out. Cancelled events stay off it.
  const dated = events.filter((x) => x.e.startsAt && x.e.status !== "cancelled" && !x.e.unlistedAt);
  const from = now - 7 * DAY;
  const to = Math.max(now + 42 * DAY, ...dated.map((x) => x.e.startsAt!.getTime() + 5 * DAY));
  const pct = (t: number) => Math.min(97, Math.max(3, ((t - from) / (to - from)) * 100));
  const at = (t: number) => `${pct(t)}%`;
  const months = [];
  for (let d = new Date(from); d.getTime() < to; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const first = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    if (first.getTime() < to) months.push(first);
  }
  // Events whose dots would touch on the line share one dot that says how many there are.
  const clusters: { left: number; items: typeof dated }[] = [];
  for (const x of dated) {
    const p = pct(x.e.startsAt!.getTime());
    const last = clusters.at(-1);
    if (last && p - last.left < 2.5) last.items.push(x);
    else clusters.push({ left: p, items: [x] });
  }
  const day = (d: Date) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: DEFAULT_TIMEZONE }).format(d);
  // The next few events from today on: the names live here, in cards, not crowded onto the line.
  const startOfToday = now - (now % DAY);
  const next = dated.filter((x) => x.e.startsAt!.getTime() >= startOfToday).slice(0, 6);
  const tile = (d: Date, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { ...opts, timeZone: DEFAULT_TIMEZONE }).format(d);

  return (
    <>
      <div className="head">
        <div>
          <h1>{new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: DEFAULT_TIMEZONE }).format(now)}</h1>
          <p className="muted">
            {me.name.split(" ")[0]}, {live === 0 ? "nothing is live right now" : `${live} ${live === 1 ? "event is" : "events are"} live`}
            {decides && waiting > 0 ? ` and ${waiting} ${waiting === 1 ? "action is" : "actions are"} waiting for your decision.` : "."}
          </p>
        </div>
        {can(me, "event.write") && <Link className="button primary" href="/events">New event</Link>}
      </div>

      {finds > 0 && <Link href="/scout" className="notice quiet" style={{ display: "block" }}>The Scout found <b>{finds} {finds === 1 ? "event" : "events"}</b> worth a look, each with where it read about it. Review them</Link>}

      {going.length > 0 && (
        <section className="section">
          <h2>You're going <small>your team rooms</small></h2>
          <div className="upnext">
            {going.map(({ e, duty }) => (
              <Link key={e.id} href={`/rooms/${e.id}`} className="upcard">
                <span className="date"><small>{tile(e.startsAt!, { month: "short" })}</small><b>{tile(e.startsAt!, { day: "numeric" })}</b></span>
                <span className="what">
                  <b>{e.name}</b>
                  <span>{countdown(e.startsAt, now)}{duty ? ` · ${duty}` : ""}</span>
                  <span className="tags">{e.origin === "outside" ? <span className="pill outside">outside event</span> : <span className="pill">our event</span>}</span>
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {dated.length > 0 && (
        <section className="section">
          <h2>Coming up <small>{dated.length} on the calendar</small></h2>
          <div className="season" aria-label="Events over time">
            <div className="line" />
            <div className="today" style={{ left: at(now) }}><span>Today</span></div>
            {months.filter((m) => Math.abs(pct(m.getTime()) - pct(now)) > 4).map((m) => <span key={m.getTime()} className="tick" style={{ left: at(m.getTime()) }}>{new Intl.DateTimeFormat("en-IN", { month: "short" }).format(m)}</span>)}
            {clusters.map((c) => c.items.length === 1 ? (
              <Link key={c.items[0].e.id} href={`/events/${c.items[0].e.id}`} className={`dot ${c.items[0].e.status}`} style={{ left: `${c.left}%` }}
                title={`${c.items[0].e.name} · ${day(c.items[0].e.startsAt!)} · ${c.items[0].guests} registered`} aria-label={c.items[0].e.name} />
            ) : (
              <Link key={c.items[0].e.id} href="/events" className="dot many" style={{ left: `${c.left}%` }}
                title={c.items.map((x) => `${x.e.name} · ${day(x.e.startsAt!)}`).join(" | ")} aria-label={`${c.items.length} events`}>{c.items.length}</Link>
            ))}
          </div>
          {next.length > 0 && (
            <div className="upnext">
              {next.map(({ e, guests }) => (
                <Link key={e.id} href={`/events/${e.id}`} className="upcard">
                  <span className="date"><small>{tile(e.startsAt!, { month: "short" })}</small><b>{tile(e.startsAt!, { day: "numeric" })}</b></span>
                  <span className="what">
                    <b>{e.name}</b>
                    <span>{countdown(e.startsAt, now)} · {guests} registered</span>
                    <span className="tags"><span className={`pill ${e.status}`}>{e.status}</span>{e.origin === "hubspot" && <span className="pill">from HubSpot</span>}</span>
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>
      )}

      {mine.length > 0 && (
        <section className="section">
          <h2>Yours to do <small>{mine.length} open</small></h2>
          <div className="feed">
            {mine.map(({ t, eventName }) => (
              <div key={t.id} style={{ alignItems: "center" }}>
                <span>
                  {(t.payload as { leadId?: string }).leadId ? <span className="pill warm" style={{ marginRight: 8 }}>Follow-up</span> : null}{t.shortDescription}
                  <span className="small" style={{ display: "block", color: t.dueAt && t.dueAt.getTime() < now ? "var(--rose)" : "var(--faint)" }}>
                    {eventName ?? ""}{t.dueAt ? `${eventName ? " · " : ""}${t.dueAt.getTime() < now ? "Overdue: was due" : "Due"} ${formatWhen(t.dueAt, DEFAULT_TIMEZONE)}` : ""}
                  </span>
                </span>
                {can(me, "task.write") && (
                  <form action={taskStateAction} style={{ marginLeft: "auto" }}>
                    <input type="hidden" name="taskId" value={t.id} /><input type="hidden" name="state" value="done" /><input type="hidden" name="returnTo" value="/today" />
                    <button className="ghost" type="submit">Done</button>
                  </form>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      <div className="cols">
        {decides && <section className="section">
          <h2>Needs you <small>{waiting === 0 ? "nothing waiting" : `${waiting} waiting`}</small></h2>
          {approvals.length === 0 ? (
            <div className="notice quiet">You are up to date. When an agent wants to send something outside the team, it appears here first.</div>
          ) : approvals.map(({ t, by }) => <Intent key={t.id} db={db} approval={t} agent={by ?? "An agent"} compact />)}
          {waiting > approvals.length && <Link href="/inbox">See all {waiting} in the Inbox</Link>}
        </section>}

        {seesLedger && <section className="section">
          <h2>Done for you <small>by agents and automatic rules</small></h2>
          {runs.map((r) => (
            <Link key={r.id} href={`/runs/${r.id}`} className="notice good" style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <span className="dot mint live" />{r.shortDescription}
            </Link>
          ))}
          {ledger.length === 0 ? <div className="empty">Nothing yet. Registrations, reminders and agent work will show up here as they happen.</div> : (
            <div className="feed">
              {feed.map((f) => (
                <div key={f.key}>
                  <span className={`avatar ${f.kind}`}>{initials(f.name)}</span>
                  <span><span className={`who ${f.kind}`}>{f.name}</span> {f.text}{f.times > 1 && <span className="faint">, {f.times} times</span>}</span>
                  <time>{ago(f.at, now)}</time>
                </div>
              ))}
            </div>
          )}
          <p className="small"><Link href="/activity">Everything that has happened</Link></p>
        </section>}
      </div>
    </>
  );
}
