import Link from "@/components/slot";
import { and, asc, count, desc, eq, gte, inArray, ne, notInArray, notLike } from "drizzle-orm";
import { getDb } from "@/db/client";
import { discovery, event, eventMember, registration, sysAudit, sysUser, task } from "@/db/schema";
import { Intent } from "@/components/intent";
import { taskStateAction } from "@/app/actions";
import { formatWhen } from "@/lib/when";
import { ago, countdown, initials, sentence } from "@/lib/describe";
import { can, requirePrincipal } from "@/lib/session";
import { DEFAULT_TIMEZONE } from "@/lib/when";
import { Denied } from "@/components/denied";
import { defaultBanner } from "@/components/poster";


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
      .where(and(inArray(sysAudit.status, ["ok", "held"]), inArray(sysAudit.actorKind, ["agent", "service"]), notLike(sysAudit.tool, "hubspot.%"))).orderBy(desc(sysAudit.id)).limit(seesLedger ? 60 : 0),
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
      .where(and(eq(eventMember.userId, me.id), eq(event.origin, "outside"), gte(event.startsAt, new Date(now - 86_400_000)))).orderBy(asc(event.startsAt)).limit(4),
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
  // The spotlight: the very next event, with a countdown.
  const spot = next[0] ?? null;
  const spotMs = spot ? spot.e.startsAt!.getTime() - now : 0;
  const spotCount = spotMs <= 0 ? { n: "Now", label: "under way" } : spotMs < DAY ? { n: String(Math.max(1, Math.ceil(spotMs / 3600_000))), label: "hours to go" } : { n: String(Math.ceil(spotMs / DAY)), label: "days to go" };
  // Six weeks on one grid, Monday to Sunday, starting with this week.
  const keyOf = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: DEFAULT_TIMEZONE }).format(d);
  const todayKey = keyOf(new Date(now));
  const [ty, tm, td] = todayKey.split("-").map(Number);
  const todayUtc = Date.UTC(ty, tm - 1, td);
  const monday = todayUtc - ((new Date(todayUtc).getUTCDay() + 6) % 7) * DAY;
  const byDay = new Map<string, typeof dated>();
  for (const x of dated) {
    const k = keyOf(x.e.startsAt!);
    byDay.set(k, [...(byDay.get(k) ?? []), x]);
  }
  const cells = Array.from({ length: 42 }, (_, i) => {
    const d = new Date(monday + i * DAY);
    const key = d.toISOString().slice(0, 10);
    return { key, day: d.getUTCDate(), first: d.getUTCDate() === 1 || i === 0, month: new Intl.DateTimeFormat("en-IN", { month: "short", timeZone: "UTC" }).format(d), past: d.getTime() < todayUtc, events: byDay.get(key) ?? [] };
  });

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
        <section className="section ahead">
          <h2>Coming up <small>{dated.filter((x) => x.e.startsAt!.getTime() >= startOfToday).length} ahead, {dated.length} on the calendar</small></h2>
          <div className="ahead-top">
            {spot ? (
              <Link href={`/events/${spot.e.id}`} className="spot">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={spot.e.coverImageUrl ?? defaultBanner(spot.e.id)} alt="" referrerPolicy="no-referrer" />
                <span className="spot-shade" />
                <span className="spot-body">
                  <span className="spot-kicker">Next up{spot.e.origin === "outside" ? " · outside event" : ""}</span>
                  <b>{spot.e.name}</b>
                  <span className="spot-meta">{tile(spot.e.startsAt!, { weekday: "long", day: "numeric", month: "long" })}{spot.e.venue ? ` · ${spot.e.venue}` : ""}</span>
                  {spot.e.origin !== "outside" && (() => {
                    const goal = spot.e.targetRegistrations ?? spot.e.capacity;
                    return (
                      <span className="spot-bar">
                        <span><b>{spot.guests}</b> registered{goal ? ` of ${goal}` : ""}</span>
                        {goal ? <i><em style={{ width: `${Math.min(100, Math.round((spot.guests / goal) * 100))}%` }} /></i> : null}
                      </span>
                    );
                  })()}
                </span>
                <span className="spot-count"><b>{spotCount.n}</b><span>{spotCount.label}</span></span>
              </Link>
            ) : <div className="empty">Nothing is coming up. Create an event, or let the Scout find one worth attending.</div>}
            <div className="weeks" aria-label="The next six weeks">
              <div className="weeks-head">{["M", "T", "W", "T", "F", "S", "S"].map((d, i) => <span key={i}>{d}</span>)}</div>
              <div className="weeks-grid">
                {cells.map((c) => {
                  const inner = <><small>{c.first ? c.month : ""}</small><b>{c.day}</b>{c.events.length > 0 && <i>{c.events.length > 1 ? c.events.length : ""}</i>}</>;
                  const cls = `wk ${c.key === todayKey ? "today" : ""} ${c.past ? "past" : ""} ${c.events.length ? "has" : ""}`;
                  return c.events.length
                    ? <Link key={c.key} href={c.events.length === 1 ? `/events/${c.events[0].e.id}` : "/events"} className={cls} title={c.events.map((x) => x.e.name).join(" | ")}>{inner}</Link>
                    : <span key={c.key} className={cls}>{inner}</span>;
                })}
              </div>
              <p className="small faint">Six weeks at a glance. A filled day has an event; point at it for the name.</p>
            </div>
          </div>
          {next.length > 1 && (
            <div className="upnext">
              {next.slice(1).map(({ e, guests }) => {
                const goal = e.origin === "outside" ? null : e.targetRegistrations ?? e.capacity;
                return (
                  <Link key={e.id} href={`/events/${e.id}`} className="upcard">
                    <span className="date"><small>{tile(e.startsAt!, { month: "short" })}</small><b>{tile(e.startsAt!, { day: "numeric" })}</b></span>
                    <span className="what">
                      <b>{e.name}</b>
                      <span>{countdown(e.startsAt, now)}{e.origin === "outside" ? " · outside event" : ` · ${guests} registered`}</span>
                      {goal ? <span className="up-bar"><em style={{ width: `${Math.min(100, Math.round((guests / goal) * 100))}%` }} /></span> : null}
                      <span className="tags"><span className={`pill ${e.status}`}>{e.status}</span></span>
                    </span>
                  </Link>
                );
              })}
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
          {waiting > approvals.length && <Link href="/inbox">See all {waiting} in Approvals</Link>}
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
