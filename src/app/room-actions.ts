"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { and, count, eq, gte, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { sysProperty, task } from "@/db/schema";
import { runScout, scoutEnabled, scoutRunInProgress, startScoutRun } from "@/agents/scout";
import { deliverSoon } from "@/lib/deliver";
import { getGuardrails, GUARDRAIL_FIELDS } from "@/platform/guardrails";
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

/** A room, opened on one of its tabs. */
const room = (eventId: string | undefined, tab?: string) => `/rooms/${eventId}${tab ? `?tab=${tab}` : ""}`;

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
  if (result.status === "ok") return go(`/rooms/${result.output.id}?tab=team&ok=${encodeURIComponent("Added. Now choose who goes.")}`);
  return done(text(form, "discoveryId") ? "/scout" : "/rooms", result);
}

export async function addMemberAction(form: FormData) {
  const me = await requirePrincipal();
  const eventId = text(form, "eventId");
  return done(room(eventId, "team"), await invoke(await getDb(), me, "team.add_member", {
    eventId, userId: text(form, "userId"), role: text(form, "role") ?? "member", duty: text(form, "duty"),
  }), "Added to the team. They have been emailed a link to this room.");
}

export async function removeMemberAction(form: FormData) {
  const me = await requirePrincipal();
  const eventId = text(form, "eventId");
  return done(room(eventId, "team"), await invoke(await getDb(), me, "team.remove_member", { eventId, userId: text(form, "userId") }));
}

/** The budget alone, from the Budget tab. */
export async function teamBudgetAction(form: FormData) {
  const me = await requirePrincipal();
  const eventId = text(form, "eventId");
  return done(room(eventId, "money"), await invoke(await getDb(), me, "team.set_details", { eventId, teamBudget: whole(form, "teamBudget") ?? null }), "Budget saved");
}

/** The ground rules and the notes for the team, from the Rules tab. */
export async function teamRulesAction(form: FormData) {
  const me = await requirePrincipal();
  const eventId = text(form, "eventId");
  const db = await getDb();
  const rules = await invoke(db, me, "team.set_details", { eventId, teamRules: text(form, "teamRules") ?? null });
  if (rules.status !== "ok") return done(room(eventId, "rules"), rules);
  // The notes are the event's description; saving them is an ordinary event update.
  const notes = form.has("description") ? await invoke(db, me, "event.update", { eventId, description: text(form, "description") ?? "" }) : rules;
  return done(room(eventId, "rules"), notes, "Rules and notes saved");
}

/* ───────────── money and plan ───────────── */

const RECEIPT_KINDS = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

export async function addExpenseAction(form: FormData) {
  const me = await requirePrincipal();
  const eventId = text(form, "eventId");
  const back = room(eventId, "money");
  const file = form.get("receipt");
  let receipt: { name: string; mime: string; data: string } | undefined;
  if (file instanceof File && file.size > 0) {
    if (!RECEIPT_KINDS.includes(file.type)) return go(`${back}&notice=${encodeURIComponent("Attach the bill as a PDF, or a JPG, PNG or WebP photo.")}`);
    if (file.size > 3 * 1024 * 1024) return go(`${back}&notice=${encodeURIComponent("The bill is larger than 3 MB. Attach a smaller file or a photo of it.")}`);
    receipt = { name: file.name || "bill", mime: file.type, data: Buffer.from(await file.arrayBuffer()).toString("base64") };
  }
  return done(back, await invoke(await getDb(), me, "expense.add", {
    eventId, amount: whole(form, "amount"), category: text(form, "category") ?? "other", note: text(form, "note"),
    spentOn: local(form, "spentOn"), userId: text(form, "userId"), receipt,
  }), receipt ? "Claim added with its bill. It is waiting for approval." : "Claim added. It is waiting for approval.");
}

export async function removeExpenseAction(form: FormData) {
  const me = await requirePrincipal();
  return done(room(text(form, "eventId"), "money"), await invoke(await getDb(), me, "expense.remove", { expenseId: text(form, "expenseId") }));
}

export async function decideExpenseAction(form: FormData) {
  const me = await requirePrincipal();
  const decision = text(form, "decision");
  return done(room(text(form, "eventId"), "money"), await invoke(await getDb(), me, "expense.decide", { expenseId: text(form, "expenseId"), decision, note: text(form, "note") }),
    decision === "approved" ? "Claim approved" : decision === "rejected" ? "Claim turned down" : "Claim put back to waiting");
}

export async function addPlanAction(form: FormData) {
  const me = await requirePrincipal();
  const eventId = text(form, "eventId");
  return done(room(eventId, "plan"), await invoke(await getDb(), me, "plan.add", {
    eventId, startsAt: local(form, "startsAt", text(form, "timezone")), title: text(form, "title"), place: text(form, "place"), userId: text(form, "userId"),
  }), "Added to the plan");
}

export async function removePlanAction(form: FormData) {
  const me = await requirePrincipal();
  return done(room(text(form, "eventId"), "plan"), await invoke(await getDb(), me, "plan.remove", { planItemId: text(form, "planItemId") }));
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
  // Guardrail: each search costs money, so there is a ceiling on searches asked for by hand in a day.
  const [{ n: today }] = await db.select({ n: count() }).from(task)
    .where(and(eq(task.taskType, "agent_run"), gte(task.createdAt, new Date(Date.now() - 24 * 3600_000)), sql`${task.payload}->>'agent' = 'Scout'`, sql`${task.payload}->>'trigger' = 'manual'`));
  const { scoutPerDay } = await getGuardrails(db);
  if (today >= scoutPerDay) return go("/scout?notice=" + encodeURIComponent(`The Scout has run ${scoutPerDay} searches in the last day, which is its limit. It will search again tomorrow morning.`));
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


/* ───────────── agent guardrails ───────────── */

/** One built-in guardrail's tile: its value and its wording. */
export async function guardrailTileAction(form: FormData) {
  const me = await requirePrincipal();
  const key = text(form, "key") ?? "";
  const field = GUARDRAIL_FIELDS.find((f) => f.key === key);
  const amount = whole(form, "value");
  const value: Record<string, number | boolean | undefined> = field ? { [key]: amount } : key === "ownLinksOnly" ? { ownLinksOnly: form.get("on") === "on" } : {};
  if (field && !Number.isFinite(amount)) return go("/agents?notice=" + encodeURIComponent("Give a whole number for the limit."));
  return done("/agents", await invoke(await getDb(), me, "guardrails.set", { ...value, wording: { key, label: text(form, "label") ?? "", help: text(form, "help") ?? "" } }), "Guardrail saved");
}

export async function guardrailResetAction() {
  const me = await requirePrincipal();
  return done("/agents", await invoke(await getDb(), me, "guardrails.set", { reset: true }), "The built-in guardrails are back to their defaults. The ones you added are kept.");
}

/** A guardrail the admin wrote: add one, or change one. */
export async function guardrailRuleAction(form: FormData) {
  const me = await requirePrincipal();
  return done("/agents", await invoke(await getDb(), me, "guardrails.rule_save", { id: text(form, "id"), title: text(form, "title"), rule: text(form, "rule"), on: form.get("on") === "on" }), text(form, "id") ? "Guardrail saved" : "Guardrail added. Every agent follows it from its next run.");
}

export async function guardrailRuleRemoveAction(form: FormData) {
  const me = await requirePrincipal();
  return done("/agents", await invoke(await getDb(), me, "guardrails.rule_remove", { id: text(form, "id") }), "Guardrail removed");
}
