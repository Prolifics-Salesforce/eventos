import Link from "@/components/slot";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { can, requirePrincipal } from "@/lib/session";
import { Denied } from "@/components/denied";

import { event, task } from "@/db/schema";
import { agentsEnabled } from "@/agents/model";
import { ago, initials } from "@/lib/describe";
import { LiveRefresh } from "@/components/live-refresh";

export default async function Runs({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const { notice } = await searchParams;
  const me = await requirePrincipal();
  if (!can(me, "agent.run")) return <Denied title="Agent runs" />;
  const db = await getDb();
  // What the Scout searched for and found is for admins, like the finds themselves.
  const rows = await db.select({ t: task, eventName: event.name }).from(task).leftJoin(event, eq(event.id, task.eventId))
    .where(and(eq(task.taskType, "agent_run"), can(me, "scout.review") ? undefined : sql`coalesce(${task.payload}->>'agent', '') <> 'Scout'`)).orderBy(desc(task.createdAt)).limit(100);
  const busy = rows.some(({ t }) => t.state === "open" || t.state === "in_progress");
  return (
    <>
      {busy && <LiveRefresh every={4000} />}
      <div className="head"><div><h1>Agent runs</h1><p className="muted">Each piece of work an agent has taken on, with every step it took.</p></div></div>
      {notice && <div className="notice">{notice}</div>}
      {!agentsEnabled() && <div className="notice quiet">Agents are switched off. Add ANTHROPIC_API_KEY to the .env file in the project folder and restart to switch them on.</div>}
      {rows.length === 0 ? <div className="empty">No runs yet. Open an event and ask an agent for something.</div> : (
        <div className="rows">{rows.map(({ t, eventName }) => {
          const p = t.payload as { agent: string; goal: string };
          return (
            <Link key={t.id} href={`/runs/${t.id}`} className="rowlink" style={{ gridTemplateColumns: "44px minmax(0,1fr) auto" }}>
              <span className="avatar agent" style={{ width: 36, height: 36 }}>{initials(p.agent)}</span>
              <div><div className="title"><b>{p.agent}</b> · {p.goal}</div><div className="small muted">{t.number}{eventName ? `, ${eventName}` : ""}, started {ago(t.createdAt)}{t.closedAt ? `, finished ${ago(t.closedAt)}` : ""}{(p as { error?: string }).error ? ` · ${(p as { error?: string }).error}` : ""}</div></div>
              <span className={`pill ${t.state}`}>{t.state === "in_progress" ? "working" : t.state === "open" ? "queued" : t.state}</span>
            </Link>
          );
        })}</div>
      )}
    </>
  );
}
