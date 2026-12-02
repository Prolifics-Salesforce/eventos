import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { sysRole, sysUser, sysUserRole, type PrincipalKind } from "@/db/schema";
import { DEFAULT_ROLES } from "./permissions";
import { loadPrincipal, type Principal } from "./principal";

/** Create or refresh the default roles. Safe to run on every start. */
export async function seedRoles(db: Db): Promise<void> {
  for (const [name, permissions] of Object.entries(DEFAULT_ROLES)) {
    await db.insert(sysRole).values({ name, permissions }).onConflictDoUpdate({ target: sysRole.name, set: { permissions } });
  }
}

export async function createUser(
  db: Db, user: { name: string; kind: PrincipalKind; email?: string; roles: string[] },
): Promise<string> {
  const [row] = await db.insert(sysUser).values({ name: user.name, kind: user.kind, email: user.email }).returning({ id: sysUser.id });
  for (const roleName of user.roles) {
    const [role] = await db.select({ id: sysRole.id }).from(sysRole).where(eq(sysRole.name, roleName));
    if (!role) throw new Error(`Unknown role ${roleName}`);
    await db.insert(sysUserRole).values({ userId: row.id, roleId: role.id });
  }
  return row.id;
}

export const SERVICE_ACCOUNTS = [
  { name: "Public site", kind: "service" as const, roles: ["public_site"] },
  { name: "System", kind: "service" as const, roles: ["system"] },
  { name: "HubSpot", kind: "service" as const, roles: ["integration"] },
];

/** Roles and service accounts every instance needs. Safe to run on every start. */
export async function ensurePlatform(db: Db): Promise<void> {
  await seedRoles(db);
  for (const account of SERVICE_ACCOUNTS) {
    const [found] = await db.select({ id: sysUser.id }).from(sysUser).where(and(eq(sysUser.name, account.name), eq(sysUser.kind, "service")));
    if (!found) await createUser(db, account);
  }
  for (const agent of DEFAULT_AGENTS) {
    const [found] = await db.select({ id: sysUser.id }).from(sysUser).where(and(eq(sysUser.name, agent.name), eq(sysUser.kind, "agent")));
    if (!found) await createUser(db, agent);
  }
}

/**
 * Puts the roles back the way this build defines them, if anything has changed them. Returns true when it had to.
 * Roles live in the database, so an older copy of the app started against the same database (an old deployment,
 * a copy on someone's laptop) rewrites them with its own shorter list and screens vanish for everyone.
 * The scheduler calls this every minute, so the site repairs itself.
 */
export async function repairRoles(db: Db): Promise<boolean> {
  const rows = await db.select({ name: sysRole.name, permissions: sysRole.permissions }).from(sysRole);
  const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
  const drifted = Object.entries(DEFAULT_ROLES).some(([name, permissions]) => {
    const row = rows.find((r) => r.name === name);
    return !row || !same(row.permissions, permissions);
  });
  if (!drifted) return false;
  console.warn("[roles] The roles in the database did not match this build and were put back. Another copy of the app is probably running against this database.");
  await ensurePlatform(db);
  return true;
}

const serviceIds = new Map<string, string>();
/** The principal for a built-in service account, with permissions read fresh. */
export async function servicePrincipal(db: Db, name: "Public site" | "System" | "Concierge" | "HubSpot" | "Scout"): Promise<Principal> {
  let id = serviceIds.get(name);
  if (!id) {
    const [row] = await db.select({ id: sysUser.id }).from(sysUser).where(and(eq(sysUser.name, name), eq(sysUser.kind, name === "Concierge" || name === "Scout" ? "agent" : "service")));
    if (!row) throw new Error(`Service account ${name} is missing; run ensurePlatform`);
    serviceIds.set(name, (id = row.id));
  }
  const principal = await loadPrincipal(db, id);
  if (!principal) throw new Error(`Service account ${name} is inactive`);
  return principal;
}

/** The agents. They are ordinary accounts with roles, so policies can be set for each. */
export const DEFAULT_AGENTS = [
  { name: "Builder", kind: "agent" as const, roles: ["agent_builder"] },
  { name: "Lead Intelligence", kind: "agent" as const, roles: ["agent_lead"] },
  { name: "Analyst", kind: "agent" as const, roles: ["agent_analyst"] },
  { name: "Outreach", kind: "agent" as const, roles: ["agent_outreach"] },
  { name: "Concierge", kind: "agent" as const, roles: ["agent_concierge"] },
  { name: "Scout", kind: "agent" as const, roles: ["agent_scout"] },
];
