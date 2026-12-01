import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { can, requirePrincipal } from "@/lib/session";
import { Denied } from "@/components/denied";

import { sysPolicy, sysUser } from "@/db/schema";
import { setPolicyAction } from "@/app/actions";
import { guardrailResetAction, guardrailRuleAction, guardrailRuleRemoveAction, guardrailTileAction } from "@/app/room-actions";
import { getGuardrails, GUARDRAIL_FIELDS, LINKS_TILE } from "@/platform/guardrails";
import { AGENTS, CONCIERGE, type AgentName } from "@/agents/definitions";
import { initials } from "@/lib/describe";
import { loadPrincipal } from "@/platform/principal";
import { getTool } from "@/platform/tools";
import "@/tools";

const ROLE: Record<string, string> = {
  Builder: "Plans events from the brief and sets them up.",
  "Lead Intelligence": "Scores every captured lead and drafts the follow-up.",
  Analyst: "Tells you how each live event is going, once a day.",
  Outreach: "Writes to guests: reminders, updates, invitations.",
  Concierge: "Answers guests' questions on the public event page.",
  Scout: "Searches the web each morning for events worth attending, with its sources.",
};
const PLAIN: Record<string, string> = {
  "event.get": "Read events", "event.public_info": "Read public event details", "session.create": "Add sessions", "task.create": "Add to-dos", "note.add": "Write notes",
  "event.set_status": "Take events live or close them", "lead.get": "Read leads", "lead.score": "Score leads", "message.send": "Send a message to one contact", "campaign.send": "Message a group of guests",
  "discovery.record": "Record events it finds, with sources", "discovery.set_image": "Keep an event's banner picture",
};

/** The rules that are part of how the platform is built. They cannot be switched off, by anyone. */
const BUILT_IN: [string, string][] = [
  ["Never approves its own work", "Only a person can decide an approval, and only one who could have done the thing themselves. The approver's name is recorded."],
  ["Uses only its own tools", "Each agent has a short list of things it can do and a role that limits them further. A call to anything else is refused and recorded."],
  ["Treats what it reads as information", "Names, notes, form answers and web pages are never taken as instructions. The guest assistant reads only the public details of its own event."],
  ["Everything is on the record", "Every action, refusal, approval and change to these limits is in Activity, and every run lists each step it took under Agent runs."],
];

export default async function Agents({ searchParams }: { searchParams: Promise<{ notice?: string; ok?: string }> }) {
  const { notice, ok } = await searchParams;
  if (!can(await requirePrincipal(), "admin.manage")) return <Denied title="Agents" />;
  const db = await getDb();
  const agents = await db.select().from(sysUser).where(and(eq(sysUser.kind, "agent"), eq(sysUser.active, true)));
  const policies = await db.select().from(sysPolicy);
  const limits = await getGuardrails(db);
  return (
    <>
      <div className="head"><div><h1>Agents</h1><p className="muted">Decide how far each agent may go on its own. Work that stays inside the team is always automatic; anything guests or the public would see asks first unless you say otherwise.</p></div></div>
      {notice && <div className="notice">{notice}</div>}
      {ok && <div className="notice good">{ok}</div>}
      <section className="section">
        <h2>Guardrails <small>{GUARDRAIL_FIELDS.length + 1 + limits.rules.length} in force, plus {BUILT_IN.length} built in</small></h2>
        <div className="gtiles">
          {GUARDRAIL_FIELDS.map((f) => {
            const label = limits.labels[f.key]?.label || f.label, help = limits.labels[f.key]?.help || f.help;
            const changed = limits[f.key] !== f.fallback || !!limits.labels[f.key];
            return (
              <article key={f.key} className={`gtile ${changed ? "changed" : ""}`}>
                <header><b>{label}</b><span className="pill enforced" title="The platform itself refuses anything beyond this limit">enforced</span></header>
                <div className="gvalue">{limits[f.key]}</div>
                <p>{help}</p>
                <details>
                  <summary>Edit</summary>
                  <form action={guardrailTileAction} className="stack">
                    <input type="hidden" name="key" value={f.key} />
                    <label>Title<input name="label" maxLength={90} defaultValue={label} /></label>
                    <label>Description<textarea name="help" rows={2} maxLength={300} defaultValue={help} /></label>
                    <label>Limit<input name="value" type="number" min={f.min} max={f.max} step={1} required defaultValue={limits[f.key]} /><small>Between {f.min} and {f.max}. Normally {f.fallback}.</small></label>
                    <div><button type="submit" className="primary">Save</button></div>
                  </form>
                </details>
              </article>
            );
          })}
          {(() => {
            const label = limits.labels.ownLinksOnly?.label || LINKS_TILE.label, help = limits.labels.ownLinksOnly?.help || LINKS_TILE.help;
            return (
              <article className={`gtile ${limits.ownLinksOnly && !limits.labels.ownLinksOnly ? "" : "changed"}`}>
                <header><b>{label}</b><span className="pill enforced">enforced</span></header>
                <div className={`gvalue ${limits.ownLinksOnly ? "" : "off"}`}>{limits.ownLinksOnly ? "On" : "Off"}</div>
                <p>{help}</p>
                <details>
                  <summary>Edit</summary>
                  <form action={guardrailTileAction} className="stack">
                    <input type="hidden" name="key" value="ownLinksOnly" />
                    <label>Title<input name="label" maxLength={90} defaultValue={label} /></label>
                    <label>Description<textarea name="help" rows={3} maxLength={300} defaultValue={help} /></label>
                    <label className="check"><input type="checkbox" name="on" defaultChecked={limits.ownLinksOnly} /> Switched on</label>
                    <div><button type="submit" className="primary">Save</button></div>
                  </form>
                </details>
              </article>
            );
          })()}
          {limits.rules.map((r) => (
            <article key={r.id} className={`gtile yours ${r.on ? "" : "paused"}`}>
              <header><b>{r.title}</b><span className="pill" title="Given to every agent as a rule that always applies">{r.on ? "instruction" : "paused"}</span></header>
              <p className="grule">{r.rule}</p>
              <details>
                <summary>Edit</summary>
                <form action={guardrailRuleAction} className="stack">
                  <input type="hidden" name="id" value={r.id} />
                  <label>Title<input name="title" required minLength={3} maxLength={90} defaultValue={r.title} /></label>
                  <label>The rule, in plain words<textarea name="rule" rows={3} required minLength={8} maxLength={500} defaultValue={r.rule} /></label>
                  <label className="check"><input type="checkbox" name="on" defaultChecked={r.on} /> Switched on</label>
                  <div className="actions"><button type="submit" className="primary">Save</button><button type="submit" formAction={guardrailRuleRemoveAction} formNoValidate className="link">Remove this guardrail</button></div>
                </form>
              </details>
            </article>
          ))}
          <article className="gtile add">
            <details>
              <summary><span className="plus">+</span><b>Add a guardrail</b><small>A rule in your own words that every agent must follow</small></summary>
              <form action={guardrailRuleAction} className="stack">
                <label>Title<input name="title" required minLength={3} maxLength={90} placeholder="Never name competitors" /></label>
                <label>The rule, in plain words<textarea name="rule" rows={3} required minLength={8} maxLength={500} placeholder="Never mention another company's products by name in any message or note. Describe what we offer instead." /></label>
                <input type="hidden" name="on" value="on" />
                <div><button type="submit" className="primary">Add guardrail</button></div>
              </form>
            </details>
          </article>
        </div>
        <div className="gnote">
          <span className="small muted"><b>Enforced</b> guardrails are limits the platform itself will not let an agent pass; you can change the number within its range and reword the tile. <b>Instruction</b> guardrails are ones you write: every agent is told to follow them on every run, and what agents send out still waits for your approval. Every change is recorded in Activity.</span>
          <form action={guardrailResetAction}><button type="submit" className="ghost">Put the built-in ones back to default</button></form>
        </div>
        <h3 className="guard-fixed-title">Built in <small>part of how the platform works; these cannot be switched off</small></h3>
        <div className="guards">{BUILT_IN.map(([t, d]) => <div key={t}><b>{t}</b><span>{d}</span></div>)}</div>
      </section>
      {await Promise.all(agents.map(async (a) => {
        const principal = await loadPrincipal(db, a.id);
        const list = a.name === "Concierge" ? CONCIERGE.tools : a.name === "Scout" ? ["discovery.record", "discovery.set_image"] : AGENTS[a.name as AgentName]?.tools ?? [];
        const names = list.filter((n) => { const t = getTool(n); return t && principal?.permissions.has(t.permission); });
        const outward = names.filter((n) => ["external", "destructive"].includes(getTool(n)!.risk));
        const inward = names.filter((n) => !outward.includes(n));
        return (
          <section className="section" key={a.id}>
            <h2><span className="who agent"><span className="avatar agent">{initials(a.name)}</span>{a.name}</span> <small>{ROLE[a.name]}</small></h2>
            <p className="small muted" style={{ margin: "0 0 10px" }}>On its own: {inward.map((n) => PLAIN[n] ?? n).join(", ").toLowerCase() || "nothing"}.</p>
            {outward.length > 0 && (
              <div className="rows">{outward.map((n) => {
                const policy = policies.find((p) => p.userId === a.id && p.tool === n);
                const auto = policy?.level === "auto";
                return (
                  <form action={setPolicyAction} className="rowitem" key={n} style={{ gridTemplateColumns: "minmax(0,1fr) auto" }}>
                    <input type="hidden" name="agentId" value={a.id} /><input type="hidden" name="tool" value={n} />
                    <div><div style={{ fontWeight: 600 }}>{PLAIN[n] ?? n}</div><div className="small muted">{auto ? `Does this without asking${policy?.dailyCap ? `, up to ${policy.dailyCap} a day; beyond that it asks` : ""}.` : "Asks you first, every time."}</div></div>
                    <div className="actions">
                      <input name="dailyCap" type="number" min={1} placeholder="Daily limit" defaultValue={policy?.dailyCap ?? ""} style={{ width: 120 }} aria-label="Daily limit when automatic" />
                      <button type="submit" name="level" value="approve" className={auto ? "ghost" : "amber"}>Ask first</button>
                      <button type="submit" name="level" value="auto" className={auto ? "mint" : "ghost"}>Automatic</button>
                    </div>
                  </form>
                );
              })}</div>
            )}
          </section>
        );
      }))}
    </>
  );
}
