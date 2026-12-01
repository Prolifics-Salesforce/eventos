import Link from "@/components/slot";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { can, requirePrincipal } from "@/lib/session";
import { Denied } from "@/components/denied";

import { event, expense, sysUser, task } from "@/db/schema";
import { Intent } from "@/components/intent";
import { initials } from "@/lib/describe";
import { money } from "@/lib/insights";

/**
 * Approvals: everything waiting for a person's yes or no, in one place.
 * Two kinds of thing land here: an action an agent wants to take that people outside the team would see
 * (an email, a campaign, taking an event live), and an expense claim from someone sent to an event.
 */
export default async function Approvals({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const { notice } = await searchParams;
  const me = await requirePrincipal();
  if (!can(me, "approval.decide")) return <Denied title="Approvals" />;
  const db = await getDb();
  const [rows, claims] = await Promise.all([
    db.select({ t: task, by: sysUser.name }).from(task).leftJoin(sysUser, eq(sysUser.id, task.createdBy))
      .where(and(eq(task.taskType, "approval"), eq(task.state, "awaiting_approval"))).orderBy(desc(task.createdAt)),
    can(me, "team.manage")
      ? db.select({ x: expense, who: sysUser.name, eventName: event.name, currency: event.currency }).from(expense)
        .innerJoin(event, eq(event.id, expense.eventId)).leftJoin(sysUser, eq(sysUser.id, expense.userId))
        .where(eq(expense.status, "claimed")).orderBy(desc(expense.createdAt)).limit(40)
      : [],
  ]);
  const isAdmin = can(me, "admin.manage");
  return (
    <>
      <div className="head"><div><h1>Approvals</h1><p className="muted">Everything waiting for your yes or no. Nothing here happens until you decide.</p></div></div>
      {notice && <div className="notice">{notice}</div>}
      <div className="explain">
        <div><b>1</b><span><strong>An agent drafts.</strong> When an agent wants to do something people outside the team would see, such as send an email or take an event live, it stops and asks here first.</span></div>
        <div><b>2</b><span><strong>You read it as it will go out.</strong> You can reword a message before approving it, or turn it down.</span></div>
        <div><b>3</b><span><strong>It happens, with your name on it.</strong> Activity records who approved what. Agents never approve their own work.</span></div>
      </div>
      <div className="cols">
        <section className="section">
          <h2>From agents <small>{rows.length === 0 ? "nothing waiting" : `${rows.length} waiting`}</small></h2>
          {rows.length === 0
            ? <div className="notice quiet">Nothing is waiting. Agents ask here before anything leaves the team; how much each may do alone is set under Agents.</div>
            : rows.map(({ t, by }) => <Intent key={t.id} db={db} approval={t} agent={by ?? "An agent"} />)}
        </section>
        {can(me, "team.manage") && (
          <section className="section">
            <h2>Expense claims <small>{claims.length === 0 ? "nothing waiting" : `${claims.length} waiting`}</small></h2>
            {claims.length === 0 ? <div className="notice quiet">No claims are waiting. People sent to an event add what they spent, with the bill, in the event's team room.</div> : (
              <div className="claims">
                {claims.map(({ x, who, eventName, currency }) => (
                  <Link key={x.id} href={`/rooms/${x.eventId}?tab=money`} className="claim claimed" style={{ gridTemplateColumns: "auto minmax(0,1fr) auto", color: "var(--ink)" }}>
                    <span className="avatar human">{initials(who ?? "?")}</span>
                    <span className="claim-what"><b>{who}{x.note ? <span> · {x.note}</span> : null}</b><span className="small muted">{eventName}{x.userId === me.id && !isAdmin ? " · your own claim: someone else must decide it" : ""}</span></span>
                    <b className="claim-amount">{money(x.amount, currency)}</b>
                  </Link>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </>
  );
}
