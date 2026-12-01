"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { sysProperty } from "@/db/schema";
import { runScout, scoutEnabled, scoutRunInProgress, startScoutRun } from "@/agents/scout";
import { deliverSoon } from "@/lib/deliver";
import { can, requirePrincipal } from "@/lib/session";
import { go } from "@/lib/slot-server";
import { DEFAULT_TIMEZONE, zonedToIso } from "@/lib/when";
import { invoke, type InvokeResult } from "@/platform/tools";
import "@/tools";

const text = (form: FormData, key: string) => {
  const value = String(form.get(key) ?? "").trim();
  return value === "" ? undefined : value;
};
const whole = (form: FormData, key: string) => {
  const raw = text(form, key)?.replace(/[,\s₹$]/g, "");
  if (raw === undefined) return undefined;
  const n = Math.round(Number(raw));
  return Number.isFinite(n) ? n : Number.NaN;
};
const local = (form: FormData, key: string, zone = DEFAULT_TIMEZONE) => {
  const v = text(form, key);
  if (!v) return undefined;
  // A date alone means the start of that day.
  return zonedToIso(v.length === 10 ? `${v}T09:00` : v, zone);
};

function explain(result: InvokeResult): string {
  switch (result.status) {
    case "invalid": return result.issues.map((i) => `${i.path || "input"}: ${i.message}`).join("; ");
    case "denied": return result.reason;
    case "error": return result.message;
    case "pending_approval": return `Held for approval as ${result.approval.number}`;
    default: return "";
  }
}

async function done(path: string, result: InvokeResult, ok?: string): Promise<never> {
  deliverSoon();
  const join = path.includes("?") ? "&" : "?";
  if (result.status !== "ok") return go(`${path}${join}notice=${encodeURIComponent(explain(result))}`);
  revalidatePath(path.split("?")[0]);
  return go(ok ? `${path}${join}ok=${encodeURIComponent(ok)}` : path);
}

const room = (eventId: string | undefined, part?: string) => `/rooms/${eventId}${part ? `#${part}` : ""}`;

/* ───────────── outside events and the team ───────────── */

export async function addOutsideEventAction(form: FormData) {
  const me = await requirePrincipal();
  const db = await getDb();
  const zone = text(form, "timezone") ?? DEFAULT_TIMEZONE;
  const result = await invoke<{ id: string }>(db, me, "outside.create", {
    name: text(form, "name"), hostName: text(form, "hostName"), venue: text(form, "venue"), coverImageUrl: text(form, "coverImageUrl"),
    startsAt: local(form, "startsAt", zone), endsAt: local(form, "endsAt", zone), timezone: zone,
    sourceUrl: text(form, "sourceUrl"), description: text(form, "description"),
    teamBudget: whole(form, "teamBudget"), discoveryId: text(form, "discoveryId"),
  });
  if (result.status === "ok") return go(`/rooms/${result.output.id}?ok=${encodeURIComponent("Added. Now choose who goes.")}#team`);
  return done(text(form, "discoveryId") ? "/scout" : "/rooms", result);
}

export async function addMemberAction(form: FormData) {
  const me = await requirePrincipal();
  const eventId = text(form, "eventId");
  return done(room(eventId), await invoke(await getDb(), me, "team.add_member", {
    eventId, userId: text(form, "userId"), role: text(form, "role") ?? "member", duty: text(form, "duty"),
  }), "Added to the team. They have been emailed a link to this room.");
}

export async function removeMemberAction(form: FormData) {
  const me = await requirePrincipal();
  const eventId = text(form, "eventId");
  return done(room(eventId), await invoke(await getDb(), me, "team.remove_member", { eventId, userId: text(form, "userId") }));
}

export async function teamDetailsAction(form: FormData) {
  const me = await requirePrincipal();
  const eventId = text(form, "eventId");
  const budget = whole(form, "teamBudget");
  return done(room(eventId), await invoke(await getDb(), me, "team.set_details", {
    eventId, teamBudget: budget ?? null, teamRules: text(form, "teamRules") ?? null,
  }), "Saved");
}

/* ───────────── money and plan ───────────── */

export async function addExpenseAction(form: FormData) {
  const me = await requirePrincipal();
  const eventId = text(form, "eventId");
  return done(room(eventId), await invoke(await getDb(), me, "expense.add", {
    eventId, amount: whole(form, "amount"), category: text(form, "category") ?? "other", note: text(form, "note"),
    spentOn: local(form, "spentOn"), userId: text(form, "userId"),
  }), "Expense added");
}

export async function removeExpenseAction(form: FormData) {
  const me = await requirePrincipal();
  return done(room(text(form, "eventId")), await invoke(await getDb(), me, "expense.remove", { expenseId: text(form, "expenseId") }));
}

export async function addPlanAction(form: FormData) {
  const me = await requirePrincipal();
  const eventId = text(form, "eventId");
  return done(room(eventId), await invoke(await getDb(), me, "plan.add", {
    eventId, startsAt: local(form, "startsAt", text(form, "timezone")), title: text(form, "title"), place: text(form, "place"), userId: text(form, "userId"),
  }), "Added to the plan");
}

export async function removePlanAction(form: FormData) {
  const me = await requirePrincipal();
  return done(room(text(form, "eventId")), await invoke(await getDb(), me, "plan.remove", { planItemId: text(form, "planItemId") }));
}

/* ───────────── the Scout ───────────── */

export async function dismissFindAction(form: FormData) {
  const me = await requirePrincipal();
  return done("/scout", await invoke(await getDb(), me, "discovery.dismiss", { discoveryId: text(form, "discoveryId"), dismissed: text(form, "restore") !== "1" }));
}

/** Start a research pass now, for what the person typed if anything. It runs after the page has answered; the page follows it. */
export async function runScoutAction(form: FormData) {
  const me = await requirePrincipal();
  if (!can(me, "scout.review")) return go("/scout?notice=" + encodeURIComponent("Only admins can run the Scout"));
  if (!scoutEnabled()) return go("/scout?notice=" + encodeURIComponent("The Scout needs ANTHROPIC_API_KEY to search the web"));
  const db = await getDb();
  const busy = await scoutRunInProgress(db);
  if (busy) return go(`/scout?run=${busy.id}&notice=${encodeURIComponent("The Scout is already searching. Its results will appear here.")}`);
  const run = await startScoutRun(db, "manual", text(form, "ask"), me.id);
  if (!run) return go("/scout?notice=" + encodeURIComponent("The Scout could not start. Try again in a minute."));
  after(async () => {
    await runScout(db, run.id);
  });
  return go(`/scout?run=${run.id}`);
}

export async function scoutSettingsAction(form: FormData) {
  const me = await requirePrincipal();
  if (!can(me, "scout.review")) return go("/scout");
  const db = await getDb();
  for (const key of ["focus", "region"] as const) {
    const value = text(form, key);
    if (value) await db.insert(sysProperty).values({ key: `scout:${key}`, value: value.slice(0, 3000) }).onConflictDoUpdate({ target: sysProperty.key, set: { value: value.slice(0, 3000) } });
    else await db.delete(sysProperty).where(eq(sysProperty.key, `scout:${key}`));
  }
  revalidatePath("/scout");
  return go("/scout?ok=" + encodeURIComponent("Saved. The next search uses it."));
}

