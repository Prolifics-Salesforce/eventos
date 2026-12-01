import type { ReactNode } from "react";
import Link from "@/components/slot";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { event, task } from "@/db/schema";
import { signOutAction } from "@/app/actions";
import { agentsEnabled } from "@/agents/model";
import { CommandBar, type Command } from "@/components/command-bar";
import { RailNav } from "@/components/rail-nav";
import { RoomAlerts } from "@/components/room-alerts";
import { RailToggle } from "@/components/rail-toggle";
import { SlotProvider } from "@/components/slot";
import { currentSlot } from "@/lib/slot-server";
import { ThemeToggle } from "@/components/theme-toggle";
import { initials } from "@/lib/describe";
import { can, requirePrincipal, roleLabel } from "@/lib/session";
import type { Permission } from "@/platform/permissions";
import { Brand } from "@/components/brand";

export const dynamic = "force-dynamic";

/** Each screen and the permission a person needs to be shown it. The screen itself checks again. */
const SCREENS: { href: string; label: string; icon: string; needs: Permission }[] = [
  { href: "/today", label: "Today", icon: "today", needs: "event.read" }, { href: "/events", label: "Events", icon: "events", needs: "event.read" },
  { href: "/rooms", label: "Team rooms", icon: "rooms", needs: "team.join" }, { href: "/scout", label: "Scout", icon: "scout", needs: "scout.review" }, { href: "/inbox", label: "Approvals", icon: "inbox", needs: "approval.decide" },
  { href: "/insights", label: "Insights", icon: "insights", needs: "insights.read" }, { href: "/runs", label: "Agent runs", icon: "runs", needs: "agent.run" }, { href: "/agents", label: "Agents", icon: "agents", needs: "admin.manage" },
  { href: "/team", label: "Team", icon: "team", needs: "admin.manage" }, { href: "/activity", label: "Activity", icon: "activity", needs: "audit.read" }, { href: "/settings", label: "Settings", icon: "settings", needs: "admin.manage" },
];

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const principal = await requirePrincipal();
  const NAV = SCREENS.filter((s) => can(principal, s.needs));
  const db = await getDb();
  const [[waiting], runs, events] = await Promise.all([
    // Agent actions and expense claims waiting for a decision, counted together on the Approvals menu item.
    db.select({ n: sql<number>`(select count(*) from task where task_type = 'approval' and state = 'awaiting_approval')::int + ${can(principal, "team.manage") ? sql`(select count(*) from expense where status = 'claimed')::int` : sql`0`}` }).from(sql`(select 1) as one`),
    db.select({ id: task.id, payload: task.payload, state: task.state }).from(task).where(and(eq(task.taskType, "agent_run"), inArray(task.state, ["open", "in_progress"]))).orderBy(desc(task.createdAt)),
    db.select({ id: event.id, name: event.name, status: event.status }).from(event).orderBy(desc(event.createdAt)).limit(40),
  ]);
  const commands: Command[] = [
    ...events.flatMap((e) => [
      { label: e.name, href: `/events/${e.id}`, hint: `Event · ${e.status}` },
      ...(can(principal, "contact.read") ? [{ label: `${e.name}: guests`, href: `/events/${e.id}?tab=guests`, hint: "Guest list" }] : []),
      ...(can(principal, "checkin.write") ? [{ label: `${e.name}: door desk`, href: `/events/${e.id}/desk`, hint: "Check-in" }] : []),
    ]),
    ...NAV.map((n) => ({ label: n.label, href: n.href, hint: "Screen" })),
    { label: "My account", href: "/account", hint: "Screen" },
  ];
  const on = agentsEnabled();
  const slot = await currentSlot();
  return (
    <SlotProvider slot={slot}>
    <div className="shell">
      <nav className="rail" aria-label="Main">
        <div className="rail-top"><Link href="/today" className="brand" title="Prolifics Events"><Brand /></Link><RailToggle /></div>
        <RailNav items={NAV.map((n) => ({ href: n.href, label: n.label, icon: n.icon, count: n.href === "/inbox" ? waiting.n : 0 }))} />
        <div className="foot small">
          <form action={signOutAction}><button className="link" type="submit">Sign out</button></form>
        </div>
      </nav>
      <div className="main">
        <div className="topbar">
          <RailToggle />
          <CommandBar commands={commands} />
          {(() => {
            // Which agents are at work, by name, and a way straight to what they are doing.
            const names = [...new Set(runs.map((r) => String((r.payload as { agent?: string }).agent ?? "An agent")))];
            const label = !on ? "Agents are off" : runs.length === 0 ? "Agents are idle"
              : `${names.length > 2 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(" and ")} ${runs.length === 1 ? (runs[0].state === "open" ? "is queued" : "is working") : `${names.length === 1 ? "is" : "are"} on ${runs.length} runs`}`;
            const inner = <><span className={`dot ${on ? "mint" : ""} ${runs.length > 0 ? "live" : ""}`} />{label}</>;
            return runs.length > 0 && can(principal, "agent.run")
              ? <Link className="status wide" href={runs.length === 1 ? `/runs/${runs[0].id}` : "/runs"} title="See what the agents are doing">{inner}</Link>
              : <span className="status wide">{inner}</span>;
          })()}
          <div className="me">
            <ThemeToggle />
            <Link href="/account" className="chip" title="Your account"><span className="avatar">{initials(principal.name)}</span><span>{principal.name.split(" ")[0]}</span><span className={`pill role ${roleLabel(principal).toLowerCase()}`}>{roleLabel(principal)}</span></Link>
          </div>
        </div>
        <main className="page">{children}</main>
        {(can(principal, "team.join") || can(principal, "team.manage")) && <RoomAlerts />}
      </div>
    </div>
    </SlotProvider>
  );
}
