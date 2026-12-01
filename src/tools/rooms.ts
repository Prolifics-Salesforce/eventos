/**
 * Sending a team to an event, and the room the team works in.
 *
 * An outside event (hosted by a ministry, an industry body, another company) is an ordinary `event` row with
 * origin "outside": it has no registration page here and never goes to the website, but its leads, budget and
 * insights work exactly as they do for the team's own events. Any event, outside or not, can have a team: the
 * people in `event_member`. They, and those who manage teams, are the only ones who see its room.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { contact, discovery, event, eventMember, EXPENSE_CATEGORIES, expense, expenseReceipt, lead, planItem, roomMessage, sysUser, type DiscoverySource } from "@/db/schema";
import { DEFAULT_CURRENCY, DEFAULT_TIMEZONE, isCurrency, isTimeZone } from "@/lib/when";
import { nextNumber } from "@/platform/numbers";
import { loadPrincipal, type Principal } from "@/platform/principal";
import { defineTool, ToolError, type ToolContext } from "@/platform/tools";

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const when = z.iso.datetime({ offset: true });
const link = z.url().max(500).refine((u) => /^https?:\/\//.test(u), "Use a web address");

export type RoomAccess = "manager" | "member" | null;

/** Whether someone may enter an event's room: as one who manages teams, as one of the team, or not at all. */
export async function roomAccess(db: Db, principal: Principal, eventId: string): Promise<RoomAccess> {
  // Only outside events have a room.
  const [target] = await db.select({ origin: event.origin }).from(event).where(eq(event.id, eventId));
  if (!target || target.origin !== "outside") return null;
  if (principal.permissions.has("team.manage")) return "manager";
  if (!principal.permissions.has("team.join")) return null;
  const [row] = await db.select({ role: eventMember.role }).from(eventMember).where(and(eq(eventMember.eventId, eventId), eq(eventMember.userId, principal.id)));
  return row ? "member" : null;
}

async function mustEnter(ctx: ToolContext, eventId: string): Promise<RoomAccess> {
  const access = await roomAccess(ctx.db, ctx.principal, eventId);
  if (!access) throw new ToolError("not_in_team", "Only the team going to this event can do that");
  return access;
}

/** A line in the room's chat written by the platform: who joined, who spent what. */
const say = (db: Db, eventId: string, body: string) => db.insert(roomMessage).values({ eventId, kind: "system", body });

export const outsideCreate = defineTool({
  name: "outside.create",
  description: "Add an event hosted by someone else (a government body, an industry association, another company) so a team can be sent to it. It gets a room but no registration page.",
  permission: "team.manage",
  risk: "write",
  input: z.object({
    name: z.string().trim().min(2).max(160),
    hostName: z.string().trim().max(160).optional().describe("Who is putting it on, e.g. Ministry of Electronics and IT"),
    startsAt: when, endsAt: when.optional(),
    timezone: z.string().max(64).refine(isTimeZone).default(DEFAULT_TIMEZONE),
    venue: z.string().max(200).optional(),
    sourceUrl: link.optional(),
    coverImageUrl: z.url().max(1000).refine((u) => u.startsWith("https://"), "Use an https address").optional().describe("The event's own banner picture"),
    description: z.string().max(8000).optional(),
    currency: z.string().trim().toUpperCase().refine(isCurrency).default(DEFAULT_CURRENCY),
    teamBudget: z.number().int().min(0).max(1_000_000_000).optional(),
    kind: z.enum(["booth", "field", "conference"]).default("conference"),
    discoveryId: z.uuid().optional().describe("The Scout find this event comes from"),
  }),
  async handler(ctx, { discoveryId, startsAt, endsAt, ...input }) {
    if (endsAt && new Date(endsAt) < new Date(startsAt)) throw new ToolError("bad_dates", "The event cannot end before it starts");
    if (discoveryId) {
      // Scout finds are for admins: only someone who reviews them can turn one into an event, and only once.
      if (!ctx.principal.permissions.has("scout.review")) throw new ToolError("not_allowed", "Only an admin can add an event from a Scout find");
      const [find] = await ctx.db.select({ status: discovery.status }).from(discovery).where(eq(discovery.id, discoveryId));
      if (!find) throw new ToolError("not_found", "No such find");
      if (find.status === "added") throw new ToolError("already_added", "This find has already been added as an event");
    }
    const number = await nextNumber(ctx.db, "EVT");
    const [row] = await ctx.db
      .insert(event)
      .values({
        ...input, number, origin: "outside", status: "live",
        slug: `${slugify(input.name) || "event"}-${number.slice(-4)}`,
        startsAt: new Date(startsAt), endsAt: endsAt ? new Date(endsAt) : null,
        createdBy: ctx.principal.id, updatedBy: ctx.principal.id,
      })
      .returning({ id: event.id, number: event.number });
    if (discoveryId) {
      const [found] = await ctx.db.update(discovery).set({ status: "added", eventId: row.id, updatedAt: new Date(), updatedBy: ctx.principal.id })
        .where(eq(discovery.id, discoveryId)).returning({ sources: discovery.sources });
      if (found?.sources.length) {
        await say(ctx.db, row.id, `Found by the Scout agent. Sources:\n${found.sources.map((s) => `• ${s.title}: ${s.url}`).join("\n")}`);
      }
    }
    await say(ctx.db, row.id, `${ctx.principal.name} added this event.`);
    await ctx.emit("event.created", { eventId: row.id, kind: input.kind, origin: "outside" });
    return row;
  },
});

export const teamAdd = defineTool({
  name: "team.add_member",
  description: "Send a person to an event: they join its room, see its plan and chat, and can add expenses. Anyone on the team except viewers can be sent.",
  permission: "team.manage",
  risk: "write",
  input: z.object({
    eventId: z.uuid(), userId: z.uuid(),
    role: z.enum(["lead", "member"]).default("member"),
    duty: z.string().trim().max(160).optional(),
  }),
  async handler(ctx, { eventId, userId, role, duty }) {
    const [[target], person] = await Promise.all([
      ctx.db.select({ id: event.id, name: event.name, origin: event.origin }).from(event).where(eq(event.id, eventId)),
      loadPrincipal(ctx.db, userId),
    ]);
    if (!target) throw new ToolError("not_found", "No such event");
    // A team room is for an event someone else hosts and we travel to. Our own events are run from the event page.
    if (target.origin !== "outside") throw new ToolError("not_outside", "Teams are sent to outside events only. This is one of our own events, which is run from its event page.");
    if (!person || person.kind !== "human") throw new ToolError("not_found", "No such person on the team");
    if (!person.permissions.has("team.join")) throw new ToolError("cannot_join", `${person.name} is a viewer and cannot be sent to events`);
    const [existing] = await ctx.db.select({ role: eventMember.role }).from(eventMember).where(and(eq(eventMember.eventId, eventId), eq(eventMember.userId, userId)));
    await ctx.db.insert(eventMember).values({ eventId, userId, role, duty: duty || null, addedBy: ctx.principal.id })
      .onConflictDoUpdate({ target: [eventMember.eventId, eventMember.userId], set: { role, duty: duty || null } });
    if (!existing) {
      const self = userId === ctx.principal.id;
      await say(ctx.db, eventId, self ? `${person.name} joined the team${duty ? ` (${duty})` : ""}.` : `${ctx.principal.name} added ${person.name} to the team${duty ? ` (${duty})` : ""}.`);
      const [{ email }] = await ctx.db.select({ email: sysUser.email }).from(sysUser).where(eq(sysUser.id, userId));
      const base = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
      if (email && !self) {
        await ctx.enqueue({
          channel: "email", recipient: email, eventId,
          subject: `You're going to ${target.name}`,
          body: [`Hi ${person.name.split(" ")[0]},`, "", `${ctx.principal.name} has added you to the team going to ${target.name}${duty ? `, to ${duty.toLowerCase()}` : ""}.`, "", `The team's room has the plan, the budget, the chat and calls: ${base}/rooms/${eventId}`].join("\n"),
          dedupeKey: `team-added:${eventId}:${userId}`,
        });
      }
      await ctx.emit("team.member_added", { eventId, userId });
    }
    return { eventId, userId, role, added: !existing };
  },
});

export const teamRemove = defineTool({
  name: "team.remove_member",
  description: "Take a person off the team going to an event. Their expenses and leads stay.",
  permission: "team.manage",
  risk: "write",
  input: z.object({ eventId: z.uuid(), userId: z.uuid() }),
  async handler(ctx, { eventId, userId }) {
    const [gone] = await ctx.db.delete(eventMember).where(and(eq(eventMember.eventId, eventId), eq(eventMember.userId, userId))).returning({ userId: eventMember.userId });
    if (!gone) throw new ToolError("not_found", "That person is not on this team");
    const [{ name }] = await ctx.db.select({ name: sysUser.name }).from(sysUser).where(eq(sysUser.id, userId));
    await say(ctx.db, eventId, `${ctx.principal.name} took ${name} off the team.`);
    return { removed: true };
  },
});

export const teamSetDetails = defineTool({
  name: "team.set_details",
  description: "Set the team's total budget for an event and its ground rules.",
  permission: "team.manage",
  risk: "write",
  input: z.object({
    eventId: z.uuid(),
    teamBudget: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
    teamRules: z.string().max(8000).nullable().optional(),
  }),
  async handler(ctx, { eventId, ...set }) {
    const [row] = await ctx.db.update(event).set({ ...set, updatedAt: new Date(), updatedBy: ctx.principal.id }).where(eq(event.id, eventId)).returning({ id: event.id });
    if (!row) throw new ToolError("not_found", "No such event");
    if (set.teamBudget !== undefined) await say(ctx.db, eventId, `${ctx.principal.name} set the team budget.`);
    if (set.teamRules !== undefined) await say(ctx.db, eventId, `${ctx.principal.name} updated the team's rules.`);
    return row;
  },
});

export const roomPost = defineTool({
  name: "room.post",
  description: "Write in an event's team chat. Everyone in the room reads it.",
  permission: "team.join",
  risk: "write",
  input: z.object({ eventId: z.uuid(), body: z.string().trim().min(1).max(4000) }),
  async handler(ctx, { eventId, body }) {
    await mustEnter(ctx, eventId);
    const [row] = await ctx.db.insert(roomMessage).values({ eventId, authorId: ctx.principal.id, body }).returning({ id: roomMessage.id, at: roomMessage.at });
    return row;
  },
});

/** Kinds of bill that can be attached. Nothing a browser would run. */
export const RECEIPT_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const;
const MAX_RECEIPT_BYTES = 3 * 1024 * 1024;

export const expenseAdd = defineTool({
  name: "expense.add",
  description: "Claim money spent going to an event: travel, stay, food and so on, with the bill attached as a PDF or a photo. In the event's currency. It waits for approval.",
  permission: "team.join",
  risk: "write",
  redact: ["receipt"],
  input: z.object({
    receipt: z.object({
      name: z.string().trim().min(1).max(160),
      mime: z.enum(RECEIPT_TYPES),
      data: z.string().min(8).describe("The file, base64"),
    }).optional(),
    eventId: z.uuid(),
    amount: z.number().int().min(1).max(100_000_000),
    category: z.enum(EXPENSE_CATEGORIES).default("other"),
    note: z.string().trim().max(300).optional(),
    spentOn: when.optional(),
    userId: z.uuid().optional().describe("Whose expense it is. Only someone who manages teams may record one for another person"),
  }),
  async handler(ctx, { eventId, userId, spentOn, receipt, ...input }) {
    const access = await mustEnter(ctx, eventId);
    if (userId && userId !== ctx.principal.id && access !== "manager") throw new ToolError("not_yours", "You can only record your own expenses");
    // A claim is always in the name of someone who is going.
    const [going] = await ctx.db.select({ userId: eventMember.userId }).from(eventMember).where(and(eq(eventMember.eventId, eventId), eq(eventMember.userId, userId ?? ctx.principal.id)));
    if (!going) throw new ToolError("not_in_team", userId && userId !== ctx.principal.id ? "That person is not on the team going to this event" : "You are not on the team going to this event, so you have nothing to claim. Add yourself to the team first.");
    if (receipt && Math.floor((receipt.data.length * 3) / 4) > MAX_RECEIPT_BYTES) throw new ToolError("too_large", "The bill is larger than 3 MB. Attach a smaller file or a photo of it.");
    if (receipt && !/^[A-Za-z0-9+/]+=*$/.test(receipt.data)) throw new ToolError("bad_file", "The bill could not be read");
    const [row] = await ctx.db.insert(expense).values({
      ...input, eventId, userId: userId ?? ctx.principal.id, note: input.note || null, spentOn: spentOn ? new Date(spentOn) : new Date(),
      createdBy: ctx.principal.id, updatedBy: ctx.principal.id,
    }).returning({ id: expense.id });
    if (receipt) await ctx.db.insert(expenseReceipt).values({ expenseId: row.id, ...receipt });
    await ctx.emit("expense.added", { eventId, expenseId: row.id, amount: input.amount });
    return { ...row, receipt: !!receipt };
  },
});

export const expenseRemove = defineTool({
  name: "expense.remove",
  description: "Remove an expense entered by mistake. People remove their own; those who manage teams can remove any.",
  permission: "team.join",
  risk: "write",
  input: z.object({ expenseId: z.uuid() }),
  async handler(ctx, { expenseId }) {
    const [row] = await ctx.db.select().from(expense).where(eq(expense.id, expenseId));
    if (!row) throw new ToolError("not_found", "No such expense");
    const access = await mustEnter(ctx, row.eventId);
    if (row.userId !== ctx.principal.id && access !== "manager") throw new ToolError("not_yours", "You can only remove your own expenses");
    // A decided claim is a money record: only an admin removes one, and nobody removes their own once decided.
    if (row.status !== "claimed" && (!ctx.principal.permissions.has("admin.manage") || row.userId === ctx.principal.id)) throw new ToolError("decided", "This claim has already been decided, so it cannot be removed");
    await ctx.db.delete(expense).where(eq(expense.id, expenseId));
    return { removed: true };
  },
});

export const expenseDecide = defineTool({
  name: "expense.decide",
  description: "Approve an expense claim, turn it down with a reason, or put it back to waiting.",
  permission: "team.manage",
  risk: "write",
  input: z.object({ expenseId: z.uuid(), decision: z.enum(["approved", "rejected", "claimed"]), note: z.string().trim().max(300).optional() }),
  async handler(ctx, { expenseId, decision, note }) {
    // Nobody decides their own claim. An admin is the one exception, as the last person there is to ask.
    const [claim] = await ctx.db.select({ userId: expense.userId }).from(expense).where(eq(expense.id, expenseId));
    if (!claim) throw new ToolError("not_found", "No such expense");
    if (claim.userId === ctx.principal.id && !ctx.principal.permissions.has("admin.manage")) throw new ToolError("own_claim", "You cannot approve or turn down your own claim. Someone else who manages teams must decide it.");
    const [row] = await ctx.db.update(expense)
      .set({ status: decision, decidedBy: decision === "claimed" ? null : ctx.principal.id, decidedAt: decision === "claimed" ? null : new Date(), decisionNote: decision === "rejected" ? note || null : null, updatedAt: new Date(), updatedBy: ctx.principal.id })
      .where(eq(expense.id, expenseId)).returning({ id: expense.id, eventId: expense.eventId, userId: expense.userId, amount: expense.amount });
    if (!row) throw new ToolError("not_found", "No such expense");
    if (decision !== "claimed") {
      const [{ name }] = await ctx.db.select({ name: sysUser.name }).from(sysUser).where(eq(sysUser.id, row.userId));
      const [{ currency }] = await ctx.db.select({ currency: event.currency }).from(event).where(eq(event.id, row.eventId));
      const amount = new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en", { style: "currency", currency, maximumFractionDigits: 0 }).format(row.amount);
      await say(ctx.db, row.eventId, `${ctx.principal.name} ${decision === "approved" ? "approved" : "turned down"} the claim of ${amount} from ${name}${decision === "rejected" && note ? `: ${note}` : ""}.`);
    }
    await ctx.emit("expense.decided", { eventId: row.eventId, expenseId, decision });
    return { id: row.id, status: decision };
  },
});

export const roomAnnounce = defineTool({
  name: "room.announce",
  description: "Tell an event's team room that a lead was captured, so the team sees it where they talk. Says nothing when the event has no team.",
  permission: "message.send",
  risk: "write",
  input: z.object({ eventId: z.uuid(), leadId: z.uuid() }),
  async handler(ctx, { eventId, leadId }) {
    const [anyone] = await ctx.db.select({ userId: eventMember.userId }).from(eventMember).where(eq(eventMember.eventId, eventId)).limit(1);
    if (!anyone) return { announced: false };
    const [row] = await ctx.db.select({ first: contact.firstName, last: contact.lastName, title: contact.title, by: sysUser.name })
      .from(lead).innerJoin(contact, eq(contact.id, lead.contactId)).leftJoin(sysUser, eq(sysUser.id, lead.capturedBy)).where(and(eq(lead.id, leadId), eq(lead.eventId, eventId)));
    if (!row) return { announced: false };
    await say(ctx.db, eventId, `${row.by ?? "Someone"} met ${[row.first, row.last].filter(Boolean).join(" ")}${row.title ? `, ${row.title}` : ""}. It is saved as a lead.`);
    return { announced: true };
  },
});

export const planAdd = defineTool({
  name: "plan.add",
  description: "Add a line to the team's plan for an event: leaving, a flight, a session, a meeting, coming home.",
  permission: "team.join",
  risk: "write",
  input: z.object({
    eventId: z.uuid(), startsAt: when,
    title: z.string().trim().min(2).max(200),
    place: z.string().trim().max(200).optional(),
    userId: z.uuid().optional().describe("Who it is for; leave out for the whole team"),
  }),
  async handler(ctx, { eventId, startsAt, ...input }) {
    await mustEnter(ctx, eventId);
    const [row] = await ctx.db.insert(planItem).values({ ...input, place: input.place || null, eventId, startsAt: new Date(startsAt), createdBy: ctx.principal.id, updatedBy: ctx.principal.id }).returning({ id: planItem.id });
    return row;
  },
});

export const planRemove = defineTool({
  name: "plan.remove",
  description: "Take a line off the team's plan.",
  permission: "team.join",
  risk: "write",
  input: z.object({ planItemId: z.uuid() }),
  async handler(ctx, { planItemId }) {
    const [row] = await ctx.db.select({ eventId: planItem.eventId }).from(planItem).where(eq(planItem.id, planItemId));
    if (!row) throw new ToolError("not_found", "No such line");
    await mustEnter(ctx, row.eventId);
    await ctx.db.delete(planItem).where(eq(planItem.id, planItemId));
    return { removed: true };
  },
});

/* ───────────── the Scout's finds ───────────── */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
export const findKey = (name: string, startsOn: string) => `${slugify(name.replace(/\b(20\d\d)\b/g, ""))}:${startsOn.slice(0, 7)}`;

export const discoveryRecord = defineTool({
  name: "discovery.record",
  description: "Record an event found on the web, with every source it was read in. The same event found again is merged, not repeated.",
  permission: "scout.write",
  risk: "write",
  input: z.object({
    name: z.string().trim().min(3).max(200),
    host: z.string().trim().max(200).optional(),
    city: z.string().trim().max(120).optional(),
    venue: z.string().trim().max(200).optional(),
    startsOn: day, endsOn: day.optional(),
    kind: z.string().trim().max(40).optional(),
    summary: z.string().trim().max(1200).optional(),
    why: z.string().trim().max(800).optional(),
    url: link.optional(),
    confidence: z.enum(["high", "medium", "low"]).default("medium"),
    runId: z.uuid().optional().describe("The Scout run that found it"),
    sources: z.array(z.object({
      url: link, title: z.string().trim().max(300),
      kind: z.enum(["official", "news", "social", "listing", "other"]),
      quote: z.string().trim().max(600),
    })).min(1).max(8),
  }),
  async handler(ctx, input) {
    const key = findKey(input.name, input.startsOn);
    const [existing] = await ctx.db.select().from(discovery).where(eq(discovery.key, key));
    if (existing) {
      const known = new Set(existing.sources.map((s) => s.url));
      const sources: DiscoverySource[] = [...existing.sources, ...input.sources.filter((s) => !known.has(s.url))].slice(0, 12);
      await ctx.db.update(discovery).set({ sources, seen: existing.seen + 1, runId: input.runId ?? existing.runId, updatedAt: new Date(), updatedBy: ctx.principal.id }).where(eq(discovery.id, existing.id));
      return { id: existing.id, merged: true };
    }
    const [row] = await ctx.db.insert(discovery).values({ ...input, key, createdBy: ctx.principal.id, updatedBy: ctx.principal.id }).returning({ id: discovery.id });
    await ctx.emit("discovery.found", { discoveryId: row.id });
    return { id: row.id, merged: false };
  },
});

export const discoverySetImage = defineTool({
  name: "discovery.set_image",
  description: "Keep the banner picture an event's own page shows, so the find is shown with it.",
  permission: "scout.write",
  risk: "write",
  input: z.object({ discoveryId: z.uuid(), imageUrl: z.url().max(1000).refine((u) => u.startsWith("https://"), "Use an https address") }),
  async handler(ctx, { discoveryId, imageUrl }) {
    const [row] = await ctx.db.update(discovery).set({ imageUrl }).where(eq(discovery.id, discoveryId)).returning({ id: discovery.id });
    if (!row) throw new ToolError("not_found", "No such find");
    return row;
  },
});

export const discoveryDismiss = defineTool({
  name: "discovery.dismiss",
  description: "Set a find aside, or bring a set-aside find back.",
  permission: "scout.review",
  risk: "write",
  input: z.object({ discoveryId: z.uuid(), dismissed: z.boolean().default(true) }),
  async handler(ctx, { discoveryId, dismissed }) {
    const [row] = await ctx.db.update(discovery).set({ status: dismissed ? "dismissed" : "new", updatedAt: new Date(), updatedBy: ctx.principal.id })
      .where(and(eq(discovery.id, discoveryId))).returning({ id: discovery.id });
    if (!row) throw new ToolError("not_found", "No such find");
    return row;
  },
});
