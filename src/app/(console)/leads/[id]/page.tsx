import { notFound } from "next/navigation";
import Link from "@/components/slot";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { account, contact, event, lead, LEAD_STAGES, registration, sysJournal, sysOutbox, sysUser, task } from "@/db/schema";
import { followUpAction } from "@/app/actions";
import { leadAssignAction, leadNoteAction, leadStageAction, leadWorthAction } from "@/app/lead-actions";
import { Denied } from "@/components/denied";
import { ago, initials } from "@/lib/describe";
import { money } from "@/lib/insights";
import { STAGE_LABEL } from "@/lib/leads";
import { can, requirePrincipal } from "@/lib/session";
import { loadPrincipal } from "@/platform/principal";

export const dynamic = "force-dynamic";

type Moment = { at: Date; kind: "start" | "stage" | "score" | "note" | "message" | "todo" | "guest" | "agent"; title: string; body?: string; who?: string | null };

/** One lead, from the first conversation to won or lost: who owns it, where it stands, and everything that has happened. */
export default async function LeadPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string; ok?: string }> }) {
  const { id } = await params;
  const { notice, ok } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const me = await requirePrincipal();
  if (!can(me, "lead.write") && !can(me, "insights.read")) return <Denied title="Lead" />;
  const db = await getDb();
  const [row] = await db.select({ l: lead, c: contact, e: event, company: account.name }).from(lead)
    .innerJoin(contact, eq(contact.id, lead.contactId)).innerJoin(event, eq(event.id, lead.eventId)).leftJoin(account, eq(account.id, contact.accountId)).where(eq(lead.id, id));
  if (!row) notFound();
  const { l, c, e } = row;
  const ownerId = l.ownerId ?? l.capturedBy;
  const [notes, messages, todos, [guest], others, people] = await Promise.all([
    db.select({ j: sysJournal, by: sysUser.name, kind: sysUser.kind }).from(sysJournal).leftJoin(sysUser, eq(sysUser.id, sysJournal.authorId)).where(and(eq(sysJournal.tableName, "lead"), eq(sysJournal.recordId, id))).orderBy(asc(sysJournal.id)),
    db.select().from(sysOutbox).where(and(eq(sysOutbox.contactId, c.id), eq(sysOutbox.eventId, e.id))).orderBy(desc(sysOutbox.createdAt)).limit(30),
    db.select({ t: task, to: sysUser.name }).from(task).leftJoin(sysUser, eq(sysUser.id, task.assignedTo)).where(and(eq(task.taskType, "task"), sql`${task.payload}->>'leadId' = ${id}`)).orderBy(desc(task.createdAt)),
    db.select().from(registration).where(and(eq(registration.eventId, e.id), eq(registration.contactId, c.id))),
    db.select({ l: lead, name: event.name }).from(lead).innerJoin(event, eq(event.id, lead.eventId)).where(and(eq(lead.contactId, c.id), ne(lead.id, id))).orderBy(desc(lead.createdAt)).limit(6),
    db.select({ id: sysUser.id, name: sysUser.name }).from(sysUser).where(and(eq(sysUser.kind, "human"), eq(sysUser.active, true))).orderBy(asc(sysUser.name)),
  ]);
  const nameOf = (uid: string | null) => people.find((p) => p.id === uid)?.name ?? null;
  const mayEdit = can(me, "lead.write") && (can(me, "event.write") || ownerId === me.id);
  const mayAssign = can(me, "event.write");
  // People a lead can be handed to: those who can work leads.
  const owners = mayAssign ? (await Promise.all(people.map(async (p) => ({ ...p, who: await loadPrincipal(db, p.id) })))).filter((p) => p.who?.permissions.has("lead.write")) : [];
  const seesMoney = can(me, "insights.read");

  const journey: Moment[] = [{ at: l.createdAt, kind: "start", title: `Met at ${e.name}`, body: l.notes ?? undefined, who: nameOf(l.capturedBy) }];
  for (const { j, by, kind } of notes) {
    const scored = j.body.match(/^Scored (\d+) \((\w+)\): ([\s\S]*)$/);
    if (scored) journey.push({ at: j.at, kind: "score", title: `Scored ${scored[1]} · ${scored[2]}`, body: scored[3], who: by });
    else if (j.kind === "system") journey.push({ at: j.at, kind: "stage", title: j.body.split(": ")[0], body: j.body.includes(": ") ? j.body.slice(j.body.indexOf(": ") + 2) : undefined, who: by });
    else journey.push({ at: j.at, kind: kind === "agent" ? "agent" : "note", title: kind === "agent" ? "Note from an agent" : "Note", body: j.body, who: by });
  }
  for (const m of messages) journey.push({ at: m.sentAt ?? m.createdAt, kind: "message", title: `${m.channel === "whatsapp" ? "WhatsApp" : "Email"} ${m.status === "sent" ? "sent" : m.status === "failed" ? "failed" : "queued"}${m.subject ? `: ${m.subject}` : ""}`, body: m.body.slice(0, 260) + (m.body.length > 260 ? "…" : "") });
  for (const { t, to } of todos) journey.push({ at: t.createdAt, kind: "todo", title: `Follow-up ${t.state === "done" ? "done" : t.state === "cancelled" ? "dropped" : "to do"}: ${t.shortDescription}`, body: t.dueAt ? `Due ${new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short" }).format(t.dueAt)}` : undefined, who: to });
  if (guest) journey.push({ at: guest.checkedInAt ?? guest.createdAt, kind: "guest", title: guest.checkedInAt ? "Checked in at the event" : `Registered for the event (${guest.status})` });
  journey.sort((a, b) => b.at.getTime() - a.at.getTime());

  const at = LEAD_STAGES.indexOf(l.stage);
  const fmt = (d: Date) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: e.timezone }).format(d);
  const daysIn = Math.max(0, Math.floor((Date.now() - (l.stageAt ?? l.createdAt).getTime()) / 86_400_000));
  const overdue = l.nextStepAt && l.nextStepAt.getTime() < Date.now() && l.stage !== "won" && l.stage !== "lost";
  const fullName = `${c.firstName} ${c.lastName ?? ""}`.trim();

  return (
    <div className="lx">
      <div className="crumb"><Link href="/insights">Insights</Link> / <Link href={`/events/${e.id}?tab=leads`}>{e.name}</Link> / {l.number}</div>
      <header className={`lx-head ${l.band ?? ""}`}>
        <span className="avatar lx-face">{initials(fullName)}</span>
        <div className="grow">
          <h1>{fullName}</h1>
          <p className="muted">{[c.title, row.company].filter(Boolean).join(" · ") || "Role not recorded"}</p>
          <p className="lx-contact"><a href={`mailto:${c.email}`}>{c.email}</a>{c.phone ? <> · <a href={`tel:${c.phone}`}>{c.phone}</a></> : null}</p>
        </div>
        <div className="lx-nums">
          <div><small>Chance</small><b>{l.score != null ? l.score : "–"}</b><span className={`pill ${l.band ?? ""}`}>{l.band ?? "not scored"}</span></div>
          {seesMoney && <div><small>Worth</small><b>{l.pipelineValue ? money(l.pipelineValue, e.currency) : "–"}</b><span className="small muted">{e.currency}</span></div>}
          <div><small>Owner</small><b className="lx-owner">{nameOf(ownerId) ?? "No one"}</b><span className="small muted">{ownerId === me.id ? "that's you" : "responsible"}</span></div>
        </div>
      </header>
      {notice && <div className="notice">{notice}</div>}
      {ok && <div className="notice good">{ok}</div>}

      <ol className={`lx-stages ${l.stage}`} aria-label="Where this lead stands">
        {LEAD_STAGES.filter((s) => s !== "lost").map((s, i) => (
          <li key={s} className={l.stage === "lost" ? (i === 0 ? "done" : "") : i < at ? "done" : i === at ? "now" : ""}><i />{STAGE_LABEL[s]}</li>
        ))}
        {l.stage === "lost" && <li className="lost now"><i />Lost</li>}
      </ol>
      <p className="small muted lx-sub">
        {STAGE_LABEL[l.stage]} for {daysIn === 0 ? "less than a day" : `${daysIn} ${daysIn === 1 ? "day" : "days"}`}.
        {l.nextStep ? <> Next: <b style={{ color: overdue ? "var(--rose)" : "var(--ink)" }}>{l.nextStep}</b>{l.nextStepAt ? ` by ${new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short" }).format(l.nextStepAt)}${overdue ? " (overdue)" : ""}` : ""}.</> : l.stage !== "won" && l.stage !== "lost" ? " No next step set." : ""}
      </p>

      <div className="lx-body">
        <section className="lx-journey">
          <h2>The journey <small>{journey.length} {journey.length === 1 ? "moment" : "moments"}, newest first</small></h2>
          <div className="lx-line">
            {journey.map((m, i) => (
              <div key={i} className={`lx-item ${m.kind}`}>
                <span className="lx-dot" aria-hidden />
                <div>
                  <b>{m.title}</b>
                  {m.body && <p>{m.body}</p>}
                  <span className="small faint">{fmt(m.at)}{m.who ? ` · ${m.who}` : ""} · {ago(m.at)}</span>
                </div>
              </div>
            ))}
          </div>
        </section>

        <aside className="lx-side">
          {mayEdit ? (
            <>
              <form action={leadStageAction} className="lx-card stack">
                <h3>Move it along</h3>
                <input type="hidden" name="leadId" value={l.id} />
                <label>Where it stands now<select name="stage" defaultValue={l.stage}>{LEAD_STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}</select></label>
                <label>What happened<textarea name="note" rows={2} maxLength={600} placeholder="Spoke on Tuesday. Wants a demo for the data team." /></label>
                <label>What happens next<input name="nextStep" maxLength={200} defaultValue={l.nextStep ?? ""} placeholder="Send the proposal" /></label>
                <label>By<input name="nextStepOn" type="date" defaultValue={l.nextStepAt ? l.nextStepAt.toISOString().slice(0, 10) : ""} /></label>
                <div><button type="submit" className="primary">Save</button></div>
              </form>
              {seesMoney && (
                <form action={leadWorthAction} className="lx-card row">
                  <input type="hidden" name="leadId" value={l.id} />
                  <label>What it could be worth, {e.currency}<input name="pipelineValue" type="number" min={0} step={1000} defaultValue={l.pipelineValue ?? ""} /></label>
                  <button type="submit" className="ghost">Save</button>
                </form>
              )}
              <form action={leadNoteAction} className="lx-card stack">
                <h3>Add a note</h3>
                <input type="hidden" name="leadId" value={l.id} />
                <textarea name="body" rows={2} required maxLength={4000} placeholder="Anything worth remembering" aria-label="Note" />
                <div><button type="submit" className="ghost">Add note</button></div>
              </form>
              {can(me, "task.write") && (
                <form action={followUpAction} className="lx-card stack">
                  <h3>Add a follow-up to-do</h3>
                  <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="leadId" value={l.id} /><input type="hidden" name="timezone" value={e.timezone} /><input type="hidden" name="returnTo" value={`/leads/${l.id}`} />
                  <label>What to do<input name="shortDescription" required minLength={2} placeholder={`Send ${c.firstName} the pricing sheet`} /></label>
                  <label>By<input name="dueOn" type="date" /></label>
                  <div><button type="submit" className="ghost">Add</button></div>
                </form>
              )}
            </>
          ) : (
            <div className="lx-card"><h3>{can(me, "lead.write") ? "This lead belongs to someone else" : "You can read this lead"}</h3><p className="small muted">{can(me, "lead.write") ? `Only ${nameOf(ownerId) ?? "its owner"} or an organiser can move it along, so two people never work the same lead.` : "Your role can see leads and their history, but not change them."}</p></div>
          )}
          {mayAssign && (
            <form action={leadAssignAction} className="lx-card row">
              <input type="hidden" name="leadId" value={l.id} />
              <label>Hand it to<select name="ownerId" defaultValue={ownerId ?? ""}>{owners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
              <button type="submit" className="ghost">Hand over</button>
            </form>
          )}
          {others.length > 0 && (
            <div className="lx-card">
              <h3>Also met at</h3>
              {others.map((o) => <Link key={o.l.id} href={`/leads/${o.l.id}`} className="lx-other"><b>{o.name}</b><span className={`pill st-${o.l.stage}`}>{STAGE_LABEL[o.l.stage]}</span></Link>)}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
