import type { ReactNode } from "react";
import Link from "@/components/slot";
import { and, asc, desc, eq, inArray, notInArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { contact, event, eventMember, EXPENSE_CATEGORIES, expense, expenseReceipt, lead, planItem, roomMessage, sysUser } from "@/db/schema";
import {
  addExpenseAction, addMemberAction, addPlanAction, decideExpenseAction, removeExpenseAction, removeMemberAction, removePlanAction, teamBudgetAction, teamRulesAction,
} from "@/app/room-actions";
import { captureLeadAction, leadValueAction } from "@/app/actions";
import { agentsEnabled } from "@/agents/model";
import { Denied } from "@/components/denied";
import { defaultBanner } from "@/components/poster";
import { RoomCall } from "@/components/room-call";
import { RoomChat, type ChatMessage } from "@/components/room-chat";
import { FilePick, RoomDock, RoomTabs, type RoomTab } from "@/components/room-shell";
import { initials } from "@/lib/describe";
import { money } from "@/lib/insights";
import { can, requirePrincipal, roleLabel } from "@/lib/session";
import { here } from "@/lib/slot-server";
import { isoToZonedLocal } from "@/lib/when";
import { loadPrincipal } from "@/platform/principal";
import { roomAccess } from "@/tools/rooms";

export const dynamic = "force-dynamic";

const CATEGORY_LABEL: Record<string, string> = { travel: "Travel", stay: "Stay", food: "Food", "local transport": "Local transport", registration: "Registration fees", booth: "Booth", gifts: "Gifts and giveaways", other: "Other" };
const STATUS_LABEL = { claimed: "Waiting", approved: "Approved", rejected: "Turned down" } as const;
const DAY = 86_400_000;

const icon = (d: ReactNode) => <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{d}</svg>;
const I = {
  home: icon(<><path d="M3.5 9 10 3.5 16.5 9v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" /><path d="M8 16.5v-5h4v5" /></>),
  plan: icon(<><circle cx="10" cy="10" r="6.5" /><path d="M10 6.5V10l2.5 1.5" /></>),
  money: icon(<><rect x="2.5" y="5" width="15" height="10.5" rx="2.2" /><path d="M2.5 8.5h15M6 12.5h3" /></>),
  met: icon(<><circle cx="7.3" cy="7" r="2.8" /><path d="M2.5 16.5c.4-2.7 2.3-4.3 4.8-4.3s4.400 1.600 4.800 4.300" /><path d="M14.5 5.500v5M12 8h5" /></>),
  rules: icon(<><path d="M5 3.5h8l3 3v10H5z" /><path d="M8 9.5h5M8 12.5h5" /></>),
  team: icon(<><circle cx="7.3" cy="7" r="2.8" /><path d="M2.5 16.5c.4-2.7 2.3-4.3 4.8-4.3s4.400 1.600 4.800 4.300" /><path d="M13 4.600a2.600 2.600 0 0 1 0 5M14.300 12.400c1.700.5 2.900 1.900 3.200 4.100" /></>),
  when: icon(<><rect x="3" y="4.5" width="14" height="12.5" rx="2.5" /><path d="M3 8.5h14M7 2.5v3.5M13 2.5v3.5" /></>),
  where: icon(<><path d="M10 17.500s5.500-4.700 5.500-9a5.500 5.500 0 0 0-11 0c0 4.300 5.500 9 5.500 9z" /><circle cx="10" cy="8.500" r="2" /></>),
  link: icon(<><path d="M8.500 11.500a3.500 3.500 0 0 0 5 0l2.500-2.500a3.500 3.500 0 0 0-5-5L10 5" /><path d="M11.500 8.500a3.500 3.500 0 0 0-5 0L4 11a3.500 3.500 0 0 0 5 5l1-1" /></>),
  bill: icon(<path d="m15.500 9.500-5.700 5.700a3.500 3.500 0 0 1-5-5l6.400-6.400a2.300 2.300 0 0 1 3.300 3.300l-6.300 6.300a1.200 1.200 0 0 1-1.700-1.700l5.600-5.600" />),
};

/** A ring that fills with the share of a budget used. */
function Ring({ pct, size = 132, tone, children }: { pct: number; size?: number; tone: string; children: ReactNode }) {
  const r = 44;
  const c = 2 * Math.PI * r;
  return (
    <span className={`ring-chart ${tone}`} style={{ width: size, height: size }}>
      <svg viewBox="0 0 100 100" aria-hidden>
        <circle cx="50" cy="50" r={r} className="track" />
        <circle cx="50" cy="50" r={r} className="fill" strokeDasharray={`${(Math.min(100, Math.max(0, pct)) / 100) * c} ${c}`} transform="rotate(-90 50 50)" />
      </svg>
      <span className="ring-in">{children}</span>
    </span>
  );
}

/** One page for everything about a team going to an event: plan, people, money, results, chat and calls. */
export default async function Room({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string; ok?: string; join?: string; tab?: string }> }) {
  const me = await requirePrincipal();
  const { id } = await params;
  const { notice, ok, join, tab } = await searchParams;
  const db = await getDb();
  const access = /^[0-9a-f-]{36}$/i.test(id) ? await roomAccess(db, me, id) : null;
  if (!access) return <Denied title="Team room" />;
  const [e] = await db.select().from(event).where(eq(event.id, id));
  if (!e) return <Denied title="Team room" />;
  const manages = access === "manager";
  const isAdmin = can(me, "admin.manage");

  const [team, spends, plan, leads, chat] = await Promise.all([
    db.select({ m: eventMember, name: sysUser.name }).from(eventMember).innerJoin(sysUser, eq(sysUser.id, eventMember.userId)).where(eq(eventMember.eventId, id)).orderBy(asc(eventMember.addedAt)),
    db.select({ x: expense, name: sysUser.name }).from(expense).leftJoin(sysUser, eq(sysUser.id, expense.userId)).where(eq(expense.eventId, id)).orderBy(desc(expense.createdAt)),
    db.select().from(planItem).where(eq(planItem.eventId, id)).orderBy(asc(planItem.startsAt)),
    db.select({ l: lead, c: contact, by: sysUser.name }).from(lead).innerJoin(contact, eq(contact.id, lead.contactId)).leftJoin(sysUser, eq(sysUser.id, lead.capturedBy)).where(eq(lead.eventId, id)).orderBy(desc(lead.createdAt)),
    db.select({ id: roomMessage.id, kind: roomMessage.kind, body: roomMessage.body, at: roomMessage.at, authorId: roomMessage.authorId, author: sysUser.name })
      .from(roomMessage).leftJoin(sysUser, eq(sysUser.id, roomMessage.authorId)).where(eq(roomMessage.eventId, id)).orderBy(desc(roomMessage.id)).limit(120),
  ]);
  const bills = spends.length ? await db.select({ id: expenseReceipt.expenseId, name: expenseReceipt.name }).from(expenseReceipt).where(inArray(expenseReceipt.expenseId, spends.map((s) => s.x.id))) : [];
  // People who could still be sent: active people on the team, except viewers, not already going.
  const candidates = manages
    ? await Promise.all((await db.select({ id: sysUser.id, name: sysUser.name }).from(sysUser)
      .where(and(eq(sysUser.kind, "human"), eq(sysUser.active, true), team.length ? notInArray(sysUser.id, team.map((t) => t.m.userId)) : undefined)).orderBy(asc(sysUser.name)))
      .map(async (u) => ({ ...u, who: await loadPrincipal(db, u.id) })))
      .then((all) => all.filter((u) => u.who?.permissions.has("team.join")).map((u) => ({ id: u.id, name: u.name, role: roleLabel(u.who!) })))
    : [];

  const now = Date.now();
  const cur = e.currency;
  const zone = e.timezone;
  const counted = spends.filter((s) => s.x.status !== "rejected");
  const spent = counted.reduce((t, s) => t + s.x.amount, 0);
  const approved = spends.filter((s) => s.x.status === "approved").reduce((t, s) => t + s.x.amount, 0);
  const waiting = spends.filter((s) => s.x.status === "claimed");
  const waitingSum = waiting.reduce((t, s) => t + s.x.amount, 0);
  const budget = e.teamBudget ?? 0;
  const left = budget - spent;
  const used = budget > 0 ? Math.round((spent / budget) * 100) : 0;
  const tone = budget > 0 && left < 0 ? "over" : used > 80 ? "warn" : "";
  const byCategory = EXPENSE_CATEGORIES.map((c) => ({ c, total: counted.filter((s) => s.x.category === c).reduce((t, s) => t + s.x.amount, 0) })).filter((r) => r.total > 0).sort((a, b) => b.total - a.total);
  const perPerson = (userId: string) => ({
    spent: counted.filter((s) => s.x.userId === userId).reduce((t, s) => t + s.x.amount, 0),
    leads: leads.filter((l) => l.l.capturedBy === userId).length,
    hot: leads.filter((l) => l.l.capturedBy === userId && l.l.band === "hot").length,
  });
  const topSpend = Math.max(1, ...team.map((t) => perPerson(t.m.userId).spent), ...byCategory.map((b) => b.total));
  // Money that leads could be worth is shown to those who may see insights, as everywhere else.
  const seesMoney = can(me, "insights.read");
  const pipeline = seesMoney ? leads.reduce((t, l) => t + (l.l.pipelineValue ?? 0), 0) : 0;
  const hot = leads.filter((l) => l.l.band === "hot").length;
  const warm = leads.filter((l) => l.l.band === "warm").length;
  const costPerLead = leads.length && spent ? Math.round(spent / leads.length) : null;
  const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { ...o, timeZone: zone }).format(d);
  const dayKey = (d: Date) => fmt(d, { weekday: "long", day: "numeric", month: "long" });
  const clock = (d: Date) => fmt(d, { hour: "numeric", minute: "2-digit" });
  const days = [...new Set(plan.map((p) => dayKey(p.startsAt)))];
  const nameOf = (userId: string | null) => team.find((t) => t.m.userId === userId)?.name ?? "";
  const hidden = <input type="hidden" name="eventId" value={id} />;
  const initial: ChatMessage[] = chat.reverse().map((m) => ({ ...m, at: m.at.toISOString() }));
  const amGoing = team.some((t) => t.m.userId === me.id);
  const receiptBase = await here("/receipts");
  const rules = (e.teamRules ?? "").split("\n").map((l) => l.replace(/^\s*(?:[-•*]|\d+[.)])\s*/, "").trim()).filter(Boolean);
  const outside = e.origin === "outside";
  const upcoming = plan.filter((p) => p.startsAt.getTime() >= now - 3600_000).slice(0, 4);

  // Where the trip stands: getting ready, on the way, there, or back and wrapping up.
  const start = e.startsAt?.getTime() ?? null;
  const end = e.endsAt?.getTime() ?? (start ? start + 8 * 3600_000 : null);
  const stage = !start ? 0 : now < start - 2 * DAY ? 0 : now < start ? 1 : now <= (end ?? start) ? 2 : 3;
  const STAGES = ["Getting ready", "On the way", "At the event", "Wrapping up"];
  const daysTo = start ? Math.ceil((start - now) / DAY) : null;
  const since = start ? Math.max(1, Math.floor((now - (end ?? start)) / DAY)) : 0;
  const count = !start ? { n: "–", label: "date to be set" }
    : stage === 2 ? { n: "Live", label: "happening now" }
    : stage === 3 ? { n: String(since), label: `${since === 1 ? "day" : "days"} since it ended` }
    : daysTo! <= 1 ? { n: String(Math.max(1, Math.ceil((start - now) / 3600_000))), label: "hours to go" }
    : { n: String(daysTo), label: "days to go" };

  const tabs: RoomTab[] = [
    { key: "overview", label: "Overview", icon: I.home },
    { key: "plan", label: "Plan", icon: I.plan, count: plan.length || undefined },
    { key: "money", label: "Budget", icon: I.money, count: waiting.length ? `${waiting.length} waiting` : undefined },
    { key: "met", label: "People met", icon: I.met, count: leads.length || undefined },
    { key: "rules", label: "Rules", icon: I.rules },
    { key: "team", label: "Team", icon: I.team, count: team.length || undefined },
  ];

  /* ───────────── overview ───────────── */
  const overview = (
    <div className="bento">
      <a className="tile-card span2" href="?tab=money" data-tab="money">
        <span className="tc-head">{I.money}<b>Budget</b><em>Open</em></span>
        <span className="budget-glance">
          <Ring pct={budget ? used : spent ? 100 : 0} tone={tone}><b>{budget ? `${Math.min(used, 999)}%` : "–"}</b><small>{budget ? "used" : "no budget"}</small></Ring>
          <span className="glance-nums">
            <span><small>Spent</small><b>{money(spent, cur)}</b></span>
            <span><small>{budget ? (left >= 0 ? "Left" : "Over by") : "Budget"}</small><b className={left < 0 && budget ? "bad" : ""}>{budget ? money(Math.abs(left), cur) : "Not set"}</b></span>
            <span><small>Waiting for approval</small><b>{waiting.length ? `${money(waitingSum, cur)} · ${waiting.length}` : "Nothing"}</b></span>
          </span>
        </span>
      </a>
      <a className="tile-card" href="?tab=met" data-tab="met">
        <span className="tc-head">{I.met}<b>People met</b><em>Open</em></span>
        <span className="big-num">{leads.length}</span>
        <span className="tc-foot">{leads.length === 0 ? "Log each conversation and it becomes a lead" : <>{hot ? <span className="pill hot">{hot} hot</span> : null}{warm ? <span className="pill warm">{warm} warm</span> : null}{pipeline ? <span className="pill">{money(pipeline, cur)} pipeline</span> : null}{!hot && !warm && !pipeline ? "Not scored yet" : null}</>}</span>
      </a>
      <a className="tile-card" href="?tab=plan" data-tab="plan">
        <span className="tc-head">{I.plan}<b>Next on the plan</b><em>Open</em></span>
        {upcoming.length === 0 ? <span className="tc-empty">{plan.length ? "Everything on the plan is done." : "Nothing planned yet. Add travel, sessions and meetings."}</span> : (
          <span className="mini-plan">{upcoming.map((p) => <span key={p.id}><time>{fmt(p.startsAt, { day: "numeric", month: "short" })} · {clock(p.startsAt)}</time><b>{p.title}</b></span>)}</span>
        )}
      </a>
      <a className="tile-card" href="?tab=team" data-tab="team">
        <span className="tc-head">{I.team}<b>The team</b><em>Open</em></span>
        {team.length === 0 ? <span className="tc-empty">No one is going yet.</span> : (
          <span className="mini-team">{team.slice(0, 5).map((t) => <span key={t.m.userId}><span className="avatar human">{initials(t.name)}</span><span><b>{t.name}{t.m.role === "lead" ? " · lead" : ""}</b><small>{t.m.duty ?? "No duty set"}</small></span></span>)}{team.length > 5 && <small className="faint">and {team.length - 5} more</small>}</span>
        )}
      </a>
      <a className="tile-card" href="?tab=rules" data-tab="rules">
        <span className="tc-head">{I.rules}<b>Rules</b><em>Open</em></span>
        {rules.length === 0 ? <span className="tc-empty">{manages ? "No ground rules yet. Add dress code, reporting and what may be promised." : "No ground rules have been set."}</span> : (
          <ol className="mini-rules">{rules.slice(0, 3).map((r, i) => <li key={i}>{r}</li>)}{rules.length > 3 && <li className="more">and {rules.length - 3} more</li>}</ol>
        )}
      </a>
      <div className="tile-card span2 about">
        <span className="tc-head">{I.where}<b>About the event</b></span>
        <dl>
          {e.hostName && <><dt>Hosted by</dt><dd>{e.hostName}</dd></>}
          <dt>When</dt><dd>{e.startsAt ? fmt(e.startsAt, { weekday: "short", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" }) : "To be announced"}{e.endsAt ? ` to ${fmt(e.endsAt, dayKey(e.endsAt) === dayKey(e.startsAt ?? e.endsAt) ? { hour: "numeric", minute: "2-digit" } : { weekday: "short", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" })}` : ""}</dd>
          {e.venue && <><dt>Where</dt><dd>{e.venue}</dd></>}
          {e.sourceUrl && <><dt>Its own page</dt><dd><a href={e.sourceUrl} target="_blank" rel="noopener noreferrer">{e.sourceUrl.replace(/^https?:\/\/(www\.)?/, "").slice(0, 60)}</a></dd></>}
        </dl>
        {outside && e.description && <p className="about-notes">{e.description.slice(0, 420)}{e.description.length > 420 ? "…" : ""}</p>}
      </div>
    </div>
  );

  /* ───────────── plan ───────────── */
  const planPanel = (
    <>
      <div className="panel-head"><div><h2>The plan</h2><p className="muted small">Door to door, in {zone.replace(/_/g, " ")} time. Anyone on the team can add to it.</p></div></div>
      <form action={addPlanAction} className="quick-add">
        {hidden}<input type="hidden" name="timezone" value={zone} />
        <label style={{ flexBasis: 210 }}>When<input name="startsAt" type="datetime-local" required defaultValue={isoToZonedLocal(e.startsAt, zone)} /></label>
        <label style={{ flexGrow: 2 }}>What<input name="title" required minLength={2} maxLength={200} placeholder="Flight 6E 2134 to Mumbai" /></label>
        <label>Where<input name="place" maxLength={200} placeholder="Terminal 1" /></label>
        {team.length > 0 && <label style={{ flexBasis: 150 }}>For<select name="userId" defaultValue=""><option value="">Everyone</option>{team.map((t) => <option key={t.m.userId} value={t.m.userId}>{t.name}</option>)}</select></label>}
        <button type="submit" className="primary">Add</button>
      </form>
      {plan.length === 0 ? <div className="empty">Nothing planned yet. Start with when the team leaves, then travel, sessions to attend, meetings and the trip home.</div> : (
        <div className="timeline">
          {days.map((d) => (
            <div key={d} className="tl-day">
              <h3>{d}</h3>
              {plan.filter((p) => dayKey(p.startsAt) === d).map((p) => (
                <div key={p.id} className={`tl-item ${p.startsAt.getTime() < now ? "past" : ""}`}>
                  <time>{clock(p.startsAt)}</time>
                  <span className="tl-dot" aria-hidden />
                  <div className="tl-card">
                    <b>{p.title}</b>
                    {(p.place || p.userId) && <span className="small muted">{[p.place, p.userId ? `for ${nameOf(p.userId) || "one person"}` : ""].filter(Boolean).join(" · ")}</span>}
                    <form action={removePlanAction}>{hidden}<input type="hidden" name="planItemId" value={p.id} /><button className="link" type="submit">Remove</button></form>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </>
  );

  /* ───────────── budget and claims ───────────── */
  const moneyPanel = (
    <>
      <div className="money-top">
        <Ring pct={budget ? used : spent ? 100 : 0} size={168} tone={tone}><b>{budget ? `${Math.min(used, 999)}%` : money(spent, cur)}</b><small>{budget ? "of the budget used" : "spent"}</small></Ring>
        <div className="money-nums">
          <div><small>Team budget</small><b>{budget ? money(budget, cur) : "Not set"}</b></div>
          <div><small>Approved</small><b>{money(approved, cur)}</b></div>
          <div><small>Waiting for approval</small><b>{money(waitingSum, cur)}</b></div>
          <div><small>{budget && left < 0 ? "Over budget by" : "Left"}</small><b className={budget && left < 0 ? "bad" : "good"}>{budget ? money(Math.abs(left), cur) : "–"}</b></div>
          {manages && (
            <form action={teamBudgetAction} className="budget-set">
              {hidden}<label>Change the budget, {cur}<input name="teamBudget" inputMode="numeric" defaultValue={e.teamBudget ?? ""} placeholder="150000" /></label><button type="submit" className="ghost">Save</button>
            </form>
          )}
        </div>
      </div>

      {spent > 0 && (
        <div className="bars-2">
          <div><h3>Where it went</h3>{byCategory.map((r) => <div key={r.c} className="hbar"><span>{CATEGORY_LABEL[r.c]}</span><i><em style={{ width: `${(r.total / topSpend) * 100}%` }} /></i><b>{money(r.total, cur)}</b></div>)}</div>
          <div><h3>Who spent it</h3>{team.map((t) => ({ t, p: perPerson(t.m.userId) })).filter((x) => x.p.spent > 0).map(({ t, p }) => <div key={t.m.userId} className="hbar"><span>{t.name}</span><i><em style={{ width: `${(p.spent / topSpend) * 100}%` }} /></i><b>{money(p.spent, cur)}</b></div>)}</div>
        </div>
      )}

      {(amGoing || manages) && (
        <form action={addExpenseAction} className="claim-form">
          {hidden}
          <h3>Claim an expense <small>attach the bill as a PDF or a photo, up to 3 MB</small></h3>
          <div className="claim-grid">
            <label>Amount, {cur}<input name="amount" inputMode="numeric" required placeholder="4500" /></label>
            <label>For<select name="category" defaultValue="travel">{EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</select></label>
            <label>Spent on<input name="spentOn" type="date" /></label>
            {manages && team.length > 0 && <label>Spent by<select name="userId" defaultValue={amGoing ? me.id : team[0].m.userId}>{team.map((t) => <option key={t.m.userId} value={t.m.userId}>{t.name}</option>)}</select></label>}
            <label className="wide">What it was<input name="note" maxLength={300} placeholder="Cab from the airport to the venue" /></label>
          </div>
          <div className="claim-foot">
            <FilePick name="receipt" accept="application/pdf,image/jpeg,image/png,image/webp" label="Attach the bill" />
            <button type="submit" className="primary">Submit the claim</button>
          </div>
        </form>
      )}

      <h3 className="list-title">Claims <small>{spends.length === 0 ? "none yet" : `${spends.length} in all${waiting.length ? `, ${waiting.length} waiting` : ""}`}</small></h3>
      {spends.length === 0 ? <div className="empty">No claims yet. Each person adds what they spent with the bill; {manages ? "you approve them here." : "an admin approves it."}</div> : (
        <div className="claims">
          {spends.map(({ x, name }) => {
            const bill = bills.find((b) => b.id === x.id);
            return (
              <div key={x.id} className={`claim ${x.status}`}>
                <span className="avatar human" title={name ?? ""}>{initials(name ?? "?")}</span>
                <div className="claim-what">
                  <b>{CATEGORY_LABEL[x.category]}{x.note ? <span> · {x.note}</span> : null}</b>
                  <span className="small muted">{name} · {fmt(x.spentOn, { day: "numeric", month: "short" })}{x.status === "rejected" && x.decisionNote ? ` · ${x.decisionNote}` : ""}</span>
                </div>
                {bill ? <a className="bill" href={`${receiptBase}/${x.id}`} target="_blank" rel="noopener noreferrer" title={bill.name}>{I.bill}Bill</a> : <span className="bill none" title="No bill was attached">No bill</span>}
                <b className="claim-amount">{money(x.amount, cur)}</b>
                <span className={`pill st-${x.status}`}>{STATUS_LABEL[x.status]}</span>
                <div className="claim-acts">
                  {manages && (x.userId !== me.id || isAdmin) && x.status !== "approved" && <form action={decideExpenseAction}>{hidden}<input type="hidden" name="expenseId" value={x.id} /><input type="hidden" name="decision" value="approved" /><button className="mini ok" type="submit">Approve</button></form>}
                  {manages && (x.userId !== me.id || isAdmin) && x.status === "claimed" && (
                    <details className="turn-down">
                      <summary className="mini">Turn down</summary>
                      <form action={decideExpenseAction}>{hidden}<input type="hidden" name="expenseId" value={x.id} /><input type="hidden" name="decision" value="rejected" /><input name="note" maxLength={300} placeholder="Why (the person sees this)" aria-label="Why it is turned down" /><button className="mini" type="submit">Turn down</button></form>
                    </details>
                  )}
                  {manages && x.userId === me.id && !isAdmin && x.status === "claimed" && <span className="small faint">Someone else must decide your own claim</span>}
                  {manages && (x.userId !== me.id || isAdmin) && x.status !== "claimed" && <form action={decideExpenseAction}>{hidden}<input type="hidden" name="expenseId" value={x.id} /><input type="hidden" name="decision" value="claimed" /><button className="link" type="submit">Undo</button></form>}
                  {((x.status === "claimed" && (manages || x.userId === me.id)) || (isAdmin && x.userId !== me.id)) && <form action={removeExpenseAction}>{hidden}<input type="hidden" name="expenseId" value={x.id} /><button className="link" type="submit">Remove</button></form>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <p className="small faint">Claims that are turned down are not counted as spent. Everything else counts towards this event's cost in Insights.</p>
    </>
  );

  /* ───────────── people met ───────────── */
  const metPanel = (
    <>
      <div className="panel-head">
        <div><h2>People we met</h2><p className="muted small">Each conversation is a lead: the same record as on the event's Leads tab and in Insights{agentsEnabled() ? ", scored by the Lead Intelligence agent, which also drafts the follow-up for your approval" : ""}.</p></div>
        {can(me, "event.read") && <Link className="button ghost" href={`/events/${id}?tab=leads`}>All leads for this event</Link>}
      </div>
      <div className="met-stats">
        <div><b>{leads.length}</b><span>conversations</span></div>
        <div><b>{hot}</b><span>hot</span></div>
        <div><b>{warm}</b><span>warm</span></div>
        <div><b>{pipeline ? money(pipeline, cur) : "–"}</b><span>pipeline</span></div>
        <div><b>{money(costPerLead, cur)}</b><span>cost per lead</span></div>
      </div>
      {can(me, "lead.write") && can(me, "contact.write") && (
        <form action={captureLeadAction} className="claim-form">
          {hidden}<input type="hidden" name="returnTo" value={`/rooms/${id}?tab=met`} />
          <h3>Log a conversation <small>takes ten seconds; the team sees it in the chat</small></h3>
          <div className="claim-grid">
            <label>First name<input name="firstName" required maxLength={80} /></label>
            <label>Last name<input name="lastName" maxLength={80} /></label>
            <label>Email<input name="email" type="email" required /></label>
            <label>Role and company<input name="title" maxLength={120} placeholder="Head of Data, Axis Bank" /></label>
            <label className="wide">What you talked about<textarea name="notes" rows={2} maxLength={4000} placeholder="Moving to Azure next quarter. Wants a call with our data team in January." /></label>
          </div>
          <div className="claim-foot"><span className="small faint">Saved to the contact list too, so the same person is one record across every event.</span><button type="submit" className="primary">Save the lead</button></div>
        </form>
      )}
      {leads.length === 0 ? <div className="empty">No one logged yet. Every person the team speaks to and logs here is counted, scored and followed up, the same as at our own events.</div> : (
        <div className="met-grid">
          {leads.map(({ l, c, by }) => (
            <article key={l.id} className={`met-card ${l.band ?? ""}`}>
              <header>
                <span className="avatar">{initials(`${c.firstName} ${c.lastName ?? ""}`.trim())}</span>
                <span className="grow"><b>{c.firstName} {c.lastName ?? ""}</b><span className="small muted">{c.title ?? c.email}</span></span>
                {l.band ? <span className={`pill ${l.band}`}>{l.band}{l.score != null ? ` · ${l.score}` : ""}</span> : <span className="pill">not scored</span>}
              </header>
              {l.notes && <p>{l.notes.length > 220 ? `${l.notes.slice(0, 220)}…` : l.notes}</p>}
              <footer>
                <span className="small muted">Met by {by ?? "the team"} · {fmt(l.createdAt, { day: "numeric", month: "short" })}</span>
                {can(me, "lead.write") && (manages || l.capturedBy === me.id) ? (
                  <form action={leadValueAction} className="worth">
                    {hidden}<input type="hidden" name="leadId" value={l.id} /><input type="hidden" name="returnTo" value={`/rooms/${id}?tab=met`} />
                    <input name="pipelineValue" type="number" min={0} defaultValue={l.pipelineValue ?? ""} placeholder={`Worth, ${cur}`} aria-label={`What ${c.firstName} could be worth`} /><button className="link" type="submit">Save</button>
                  </form>
                ) : seesMoney && l.pipelineValue ? <b>{money(l.pipelineValue, cur)}</b> : null}
              </footer>
            </article>
          ))}
        </div>
      )}
    </>
  );

  /* ───────────── rules and notes ───────────── */
  const rulesPanel = (
    <>
      <div className="panel-head"><div><h2>Rules and notes</h2><p className="muted small">What everyone going agrees to, and what to know before leaving.</p></div></div>
      <div className="rules-grid">
        <div className="rule-sheet">
          <h3>Ground rules</h3>
          {rules.length === 0 ? <p className="muted">{manages ? "None yet. Write one rule per line below." : "No ground rules have been set."}</p> : <ol>{rules.map((r, i) => <li key={i}>{r}</li>)}</ol>}
        </div>
        <div className="rule-sheet notes">
          <h3>{outside ? "Notes for the team" : "About this event"}</h3>
          {e.description ? <div className="notes-body">{e.description}</div> : <p className="muted">{outside && manages ? "Nothing yet. Add who will be there and what the team should come back with." : "Nothing has been written."}</p>}
        </div>
      </div>
      {manages && (
        <details className="edit-sheet" open={rules.length === 0 && !e.description}>
          <summary className="button ghost">Edit the rules{outside ? " and notes" : ""}</summary>
          <form action={teamRulesAction} className="stack">
            {hidden}
            <label>Ground rules, one per line<textarea name="teamRules" rows={6} maxLength={8000} defaultValue={e.teamRules ?? ""} placeholder={"Formal dress on day one.\nLog every conversation as a lead the same day.\nNo pricing commitments without sales approval."} /></label>
            {outside && <label>Notes for the team<textarea name="description" rows={6} maxLength={8000} defaultValue={e.description ?? ""} placeholder="Who will be there, what we want from it, where to meet." /></label>}
            <div><button type="submit" className="primary">Save</button></div>
          </form>
        </details>
      )}
    </>
  );

  /* ───────────── team ───────────── */
  const teamPanel = (
    <>
      <div className="panel-head"><div><h2>The team</h2><p className="muted small">{manages ? "Only these people, and admins, can open this room. Each one is emailed a link when added." : "Who is going, and what each one is there to do."}</p></div></div>
      {manages && (candidates.length ? (
        <form action={addMemberAction} className="quick-add">
          {hidden}
          <label>Send<select name="userId" required defaultValue=""><option value="" disabled>Choose a person</option>{candidates.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.role}){c.id === me.id ? ", you" : ""}</option>)}</select></label>
          <label style={{ flexGrow: 2 }}>To do what<input name="duty" maxLength={160} placeholder="Meet the CIOs, run the booth" /></label>
          <label style={{ flexBasis: 150 }}>As<select name="role" defaultValue="member"><option value="member">Member</option><option value="lead">Team lead</option></select></label>
          <button type="submit" className="primary">Add to the team</button>
        </form>
      ) : <p className="small faint">Everyone who can be sent is on the team. Viewers cannot be sent to events.</p>)}
      {team.length === 0 ? <div className="empty">No one is going yet.</div> : (
        <div className="team-grid">
          {team.map(({ m, name }) => {
            const p = perPerson(m.userId);
            return (
              <article key={m.userId} className="member">
                <span className="avatar human big">{initials(name)}</span>
                <b>{name}{m.userId === me.id ? " (you)" : ""}</b>
                <span className="small muted">{m.duty ?? "No duty set"}</span>
                {m.role === "lead" && <span className="pill live">leads the team</span>}
                <div className="member-nums"><span><b>{money(p.spent, cur)}</b>spent</span><span><b>{p.leads}</b>{p.leads === 1 ? "lead" : "leads"}</span><span><b>{p.hot}</b>hot</span></div>
                {manages && <form action={removeMemberAction}>{hidden}<input type="hidden" name="userId" value={m.userId} /><button className="link" type="submit">Take off the team</button></form>}
              </article>
            );
          })}
        </div>
      )}
    </>
  );

  const banner = e.coverImageUrl ?? defaultBanner(e.id);
  return (
    <div className="rx">
      <div className="rx-left">
      <section className="rx-hero">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="rx-hero-pic" src={banner} alt="" referrerPolicy="no-referrer" />
        <div className="rx-hero-shade" />
        <div className="rx-hero-body">
          <div className="rx-hero-main">
            <p className="rx-kicker"><Link href="/rooms">Team rooms</Link><span>/</span>{outside ? "Outside event" : "Our event"}{e.hostName ? ` · hosted by ${e.hostName}` : ""}</p>
            <h1>{e.name}</h1>
            <p className="rx-meta">
              <span>{I.when}{e.startsAt ? fmt(e.startsAt, { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : "Date to be announced"}{e.endsAt && e.startsAt && dayKey(e.endsAt) !== dayKey(e.startsAt) ? ` to ${fmt(e.endsAt, { day: "numeric", month: "short" })}` : ""}</span>
              {e.venue && <span>{I.where}{e.venue}</span>}
            </p>
            <div className="rx-hero-acts">
              {e.sourceUrl && <a className="glass" href={e.sourceUrl} target="_blank" rel="noopener noreferrer">{I.link}Event's own page</a>}
              {can(me, "event.read") && <Link className="glass" href={`/events/${id}`}>Event record</Link>}
              <span className="faces">{team.slice(0, 6).map((t) => <span key={t.m.userId} className="avatar human" title={t.name}>{initials(t.name)}</span>)}{team.length > 6 && <span className="avatar">+{team.length - 6}</span>}</span>
            </div>
          </div>
          <div className="rx-count"><b>{count.n}</b><span>{count.label}</span></div>
        </div>
        <ol className="rx-stages" aria-label="Where the trip stands">
          {STAGES.map((s, i) => <li key={s} className={i < stage ? "done" : i === stage ? "now" : ""}><i />{s}</li>)}
        </ol>
      </section>

      {notice && <div className="notice">{notice}</div>}
      {ok && <div className="notice good">{ok}</div>}

      <RoomTabs tabs={tabs} initial={tab ?? "overview"} panels={{ overview, plan: planPanel, money: moneyPanel, met: metPanel, rules: rulesPanel, team: teamPanel }} />
      </div>
      <RoomDock title="Team space">
        <div className="rx-call"><RoomCall eventId={id} autoJoin={join === "voice" || join === "video" ? join : undefined} /></div>
        <RoomChat eventId={id} me={me.id} initial={initial} />
      </RoomDock>
    </div>
  );
}
