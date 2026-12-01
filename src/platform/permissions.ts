/** The permission catalogue. Roles are bundles of these; tools each require exactly one. */
export const PERMISSIONS = [
  "event.read", "event.write", "event.publish", "session.write",
  "contact.read", "contact.write", "registration.write", "checkin.write",
  "lead.write", "message.send", "task.write", "note.write", "approval.decide",
  "agent.run", "admin.manage", "account.self", "consent.write",
  /** Seeing things, where seeing is not for everyone: budgets and pipeline, and the ledger of who did what. */
  "insights.read", "audit.read",
  /** Asking for, and using, a password-reset link. Held only by the public site, which acts for someone not signed in. */
  "account.reset",
  /** A guest asking for, and using, the link to their own events. Held only by the public site. */
  "guest.portal",
  /** Keeping events in step with the HubSpot "Happenings" table: running a sync, and writing what it found. */
  "integration.sync",
  /** Sending a team to an event: adding outside events, choosing who goes, setting the team's budget, rules and plan. */
  "team.manage",
  /** Being one of the team sent to an event: its room, its chat and calls, adding expenses. Everyone but viewers. */
  "team.join",
  /** Reading what the Scout agent found, with its sources, and adding or setting aside each find. Admins only. */
  "scout.review",
  /** Recording a find. Held by the Scout agent. */
  "scout.write",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const all = [...PERMISSIONS];
const without = (...drop: Permission[]) => all.filter((p) => !drop.includes(p));

/** Roles created at start-up. Agents get roles exactly as people do. */
export const DEFAULT_ROLES: Record<string, Permission[]> = {
  admin: all,
  organiser: without("admin.manage", "account.reset", "guest.portal", "scout.review", "scout.write"),
  sales: ["event.read", "contact.read", "contact.write", "lead.write", "note.write", "account.self", "insights.read", "task.write", "team.join"],
  /** Looks, and changes nothing: a manager, a finance colleague, an agency partner. */
  viewer: ["event.read", "contact.read", "insights.read", "account.self"],
  desk: ["event.read", "contact.read", "checkin.write", "account.self", "team.join"],
  /** The public registration page acts as this service account. */
  public_site: ["registration.write", "consent.write", "account.reset", "guest.portal"],
  /** The HubSpot sync acts as this one: it creates and updates events from the HubSpot table. */
  integration: ["event.read", "event.write", "event.publish", "integration.sync"],
  /** Built-in rules (confirmations, starting agent runs) act as this one. */
  system: ["message.send", "task.write", "agent.run"],
  agent_builder: ["event.read", "event.write", "event.publish", "session.write", "task.write", "note.write"],
  agent_lead: ["event.read", "contact.read", "lead.write", "message.send", "task.write", "note.write"],
  agent_analyst: ["event.read", "contact.read", "note.write"],
  agent_outreach: ["event.read", "message.send", "note.write"],
  /** Talks to guests on the public page: reads public event details, hands questions to the team. */
  agent_concierge: ["event.read", "task.write"],
  /** Searches the web every day for events worth the team's time and records each find with its sources. */
  agent_scout: ["scout.write"],
};

/** Roles a person can be given from the Team screen. */
export const HUMAN_ROLES = ["admin", "organiser", "sales", "desk", "viewer"] as const;
