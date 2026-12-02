/** Outside events, the team sent to them, its room (chat, plan, expenses), and the Scout agent's finds. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { openDb, type Db } from "@/db/client";
import { discovery, event, eventMember, expense, expenseReceipt, lead, roomMessage, sysAudit, sysOutbox } from "@/db/schema";
import { drainEvents } from "@/platform/events";
import { pagePicture, runScout, setPageFetch, setScoutModel, startScoutRun, type ScoutModel } from "@/agents/scout";
import { sysJournal, task } from "@/db/schema";
import { eventInsights } from "@/lib/insights";
import { loadPrincipal, type Principal } from "@/platform/principal";
import { createUser, ensurePlatform, servicePrincipal } from "@/platform/seed";
import { invoke } from "@/platform/tools";
import { roomAccess } from "@/tools/rooms";
import "@/rules";

let db: Db;
let admin: Principal, organiser: Principal, sales: Principal, desk: Principal, viewer: Principal, otherSales: Principal;
let eventId: string;

const person = async (name: string, role: string) =>
  (await loadPrincipal(db, await createUser(db, { name, kind: "human", email: `${name.toLowerCase()}@rooms.test`, roles: [role] })))!;

beforeAll(async () => {
  db = await openDb();
  await ensurePlatform(db);
  admin = await person("Ada", "admin");
  organiser = await person("Omar", "organiser");
  sales = await person("Sita", "sales");
  desk = await person("Dev", "desk");
  viewer = await person("Vera", "viewer");
  otherSales = await person("Sam", "sales");
});
afterAll(() => setScoutModel(undefined as never));

describe("outside events", () => {
  it("an organiser adds an event hosted by someone else; it is live, outside, and has a room", async () => {
    const r = await invoke<{ id: string }>(db, organiser, "outside.create", {
      name: "India AI Impact Summit", hostName: "Ministry of Electronics and IT", startsAt: "2027-02-16T09:30:00+05:30",
      venue: "Bharat Mandapam, New Delhi", sourceUrl: "https://example.gov.in/summit", teamBudget: 200000,
    });
    expect(r.status).toBe("ok");
    eventId = (r as { output: { id: string } }).output.id;
    const [e] = await db.select().from(event).where(eq(event.id, eventId));
    expect(e).toMatchObject({ origin: "outside", status: "live", hostName: "Ministry of Electronics and IT", teamBudget: 200000 });
  });

  it("a sales person cannot add one; viewers and sales cannot manage teams", async () => {
    const r = await invoke(db, sales, "outside.create", { name: "Nope", startsAt: "2027-02-16T09:30:00+05:30" });
    expect(r.status).toBe("denied");
    expect((await invoke(db, sales, "team.add_member", { eventId, userId: sales.id })).status).toBe("denied");
  });
});

describe("the team", () => {
  it("sends people, but not viewers; each one added is told by email and in the chat", async () => {
    expect((await invoke(db, admin, "team.add_member", { eventId, userId: sales.id, role: "lead", duty: "Meet the CIOs" })).status).toBe("ok");
    expect((await invoke(db, admin, "team.add_member", { eventId, userId: desk.id })).status).toBe("ok");
    const refused = await invoke(db, admin, "team.add_member", { eventId, userId: viewer.id });
    expect(refused).toMatchObject({ status: "error", code: "cannot_join" });
    const mail = await db.select().from(sysOutbox).where(and(eq(sysOutbox.eventId, eventId), eq(sysOutbox.recipient, "sita@rooms.test")));
    expect(mail).toHaveLength(1);
    expect(mail[0].body).toContain(`/rooms/${eventId}`);
    const said = await db.select().from(roomMessage).where(eq(roomMessage.eventId, eventId));
    expect(said.some((m) => m.kind === "system" && m.body.includes("added Sita"))).toBe(true);
    // Adding again changes the duty but sends nothing new.
    await invoke(db, admin, "team.add_member", { eventId, userId: sales.id, role: "lead", duty: "Run the booth" });
    expect(await db.select().from(sysOutbox).where(eq(sysOutbox.recipient, "sita@rooms.test"))).toHaveLength(1);
    const [m] = await db.select().from(eventMember).where(and(eq(eventMember.eventId, eventId), eq(eventMember.userId, sales.id)));
    expect(m.duty).toBe("Run the booth");
  });

  it("only the team and those who manage teams can enter the room", async () => {
    expect(await roomAccess(db, sales, eventId)).toBe("member");
    expect(await roomAccess(db, desk, eventId)).toBe("member");
    expect(await roomAccess(db, organiser, eventId)).toBe("manager");
    expect(await roomAccess(db, otherSales, eventId)).toBeNull();
    expect(await roomAccess(db, viewer, eventId)).toBeNull();
  });

  it("the team chats; someone outside it cannot", async () => {
    expect((await invoke(db, admin, "room.post", { eventId, body: "Flights are booked." })).status).toBe("ok");
    expect((await invoke(db, desk, "room.post", { eventId, body: "Thanks!" })).status).toBe("ok");
    expect(await invoke(db, otherSales, "room.post", { eventId, body: "Hi" })).toMatchObject({ status: "error", code: "not_in_team" });
    const texts = await db.select().from(roomMessage).where(and(eq(roomMessage.eventId, eventId), eq(roomMessage.kind, "text")));
    expect(texts.map((t) => t.body)).toEqual(["Flights are booked.", "Thanks!"]);
  });

  it("plans the trip door to door", async () => {
    const r = await invoke<{ id: string }>(db, desk, "plan.add", { eventId, startsAt: "2027-02-15T06:10:00+05:30", title: "Flight to Delhi", place: "HYD T1" });
    expect(r.status).toBe("ok");
    expect((await invoke(db, otherSales, "plan.add", { eventId, startsAt: "2027-02-15T06:10:00+05:30", title: "Gatecrash" })).status).toBe("error");
    expect((await invoke(db, sales, "plan.remove", { planItemId: (r as { output: { id: string } }).output.id })).status).toBe("ok");
  });
});

describe("expenses", () => {
  it("people add their own; only a manager adds for someone else; insights count them", async () => {
    expect((await invoke(db, sales, "expense.add", { eventId, amount: 8400, category: "travel", note: "Flight" })).status).toBe("ok");
    expect(await invoke(db, sales, "expense.add", { eventId, amount: 500, userId: desk.id })).toMatchObject({ status: "error", code: "not_yours" });
    expect((await invoke(db, organiser, "expense.add", { eventId, amount: 3600, category: "stay", userId: desk.id })).status).toBe("ok");
    expect((await invoke(db, otherSales, "expense.add", { eventId, amount: 10 })).status).toBe("error");
    const ins = await eventInsights(db, eventId);
    expect(ins.money.expenses).toBe(12000);
    expect(ins.money.cost).toBe(12000);
    expect(ins.money.teamBudget).toBe(200000);
  });

  it("someone cannot remove another's expense, a manager can", async () => {
    const r = await invoke<{ id: string }>(db, desk, "expense.add", { eventId, amount: 250, category: "food" });
    const id = (r as { output: { id: string } }).output.id;
    expect(await invoke(db, sales, "expense.remove", { expenseId: id })).toMatchObject({ code: "not_yours" });
    expect((await invoke(db, admin, "expense.remove", { expenseId: id })).status).toBe("ok");
  });

  it("leads the team captures at an outside event count as that event's leads", async () => {
    const c = await invoke<{ id: string }>(db, sales, "contact.upsert", { email: "cio@bank.test", firstName: "Priya" });
    expect((await invoke(db, sales, "lead.capture", { eventId, contactId: (c as { output: { id: string } }).output.id, notes: "Moving to Azure" })).status).toBe("ok");
    const ins = await eventInsights(db, eventId);
    expect(ins.leads.total).toBe(1);
    expect(ins.money.costPerLead).toBe(12000);
  });
});

describe("claims", () => {
  const pdf = Buffer.from("%PDF-1.4 bill").toString("base64");

  it("a claim carries its bill, waits for approval, and a turned-down claim is not counted as spent", async () => {
    const before = (await eventInsights(db, eventId)).money.expenses;
    const r = await invoke<{ id: string; receipt: boolean }>(db, desk, "expense.add", { eventId, amount: 900, category: "food", note: "Team dinner", receipt: { name: "dinner.pdf", mime: "application/pdf", data: pdf } });
    expect(r).toMatchObject({ status: "ok", output: { receipt: true } });
    const id = (r as { output: { id: string } }).output.id;
    const [bill] = await db.select().from(expenseReceipt).where(eq(expenseReceipt.expenseId, id));
    expect(bill).toMatchObject({ name: "dinner.pdf", mime: "application/pdf" });
    // The file itself never reaches the audit ledger.
    const logged = await db.select().from(sysAudit).where(eq(sysAudit.tool, "expense.add"));
    expect(JSON.stringify(logged.at(-1)!.input)).not.toContain(pdf);
    expect((await eventInsights(db, eventId)).money.expenses).toBe(before + 900);

    // Only someone who manages teams decides; a member cannot approve their own claim.
    expect((await invoke(db, desk, "expense.decide", { expenseId: id, decision: "approved" })).status).toBe("denied");
    expect((await invoke(db, admin, "expense.decide", { expenseId: id, decision: "rejected", note: "No alcohol on expenses" })).status).toBe("ok");
    expect((await eventInsights(db, eventId)).money.expenses).toBe(before);
    const [x] = await db.select().from(expense).where(eq(expense.id, id));
    expect(x).toMatchObject({ status: "rejected", decidedBy: admin.id, decisionNote: "No alcohol on expenses" });
    // Once decided, the person can no longer remove it.
    expect(await invoke(db, desk, "expense.remove", { expenseId: id })).toMatchObject({ code: "decided" });
    const said = await db.select().from(roomMessage).where(eq(roomMessage.eventId, eventId));
    expect(said.some((m) => m.body.includes("turned down the claim") && m.body.includes("No alcohol"))).toBe(true);
  });

  it("refuses a file that is not a bill, or too large", async () => {
    expect((await invoke(db, desk, "expense.add", { eventId, amount: 10, receipt: { name: "x.html", mime: "text/html", data: pdf } })).status).toBe("invalid");
    const big = "A".repeat(4_200_000);
    expect(await invoke(db, desk, "expense.add", { eventId, amount: 10, receipt: { name: "big.pdf", mime: "application/pdf", data: big } })).toMatchObject({ code: "too_large" });
  });

  it("a lead captured at the event is announced in the team's room", async () => {
    const c = await invoke<{ id: string }>(db, sales, "contact.upsert", { email: "cto@retail.test", firstName: "Arjun", lastName: "Rao", title: "CTO" });
    await invoke(db, sales, "lead.capture", { eventId, contactId: (c as { output: { id: string } }).output.id });
    await drainEvents(db);
    const said = await db.select().from(roomMessage).where(eq(roomMessage.eventId, eventId));
    expect(said.some((m) => m.kind === "system" && m.body.includes("Sita met Arjun Rao, CTO"))).toBe(true);
  });
});

describe("guardrails", () => {
  it("nobody but an admin decides their own claim", async () => {
    // Omar the organiser joins the team and claims; he cannot approve it, another organiser or an admin can.
    await invoke(db, admin, "team.add_member", { eventId, userId: organiser.id });
    const r = await invoke<{ id: string }>(db, organiser, "expense.add", { eventId, amount: 700, category: "food" });
    const id = (r as { output: { id: string } }).output.id;
    expect(await invoke(db, organiser, "expense.decide", { expenseId: id, decision: "approved" })).toMatchObject({ status: "error", code: "own_claim" });
    expect(await invoke(db, organiser, "expense.decide", { expenseId: id, decision: "rejected" })).toMatchObject({ code: "own_claim" });
    expect((await invoke(db, admin, "expense.decide", { expenseId: id, decision: "approved" })).status).toBe("ok");
    // Once approved it is a money record: its owner cannot remove it.
    expect(await invoke(db, organiser, "expense.remove", { expenseId: id })).toMatchObject({ code: "decided" });
    // An admin is the one exception for their own claim.
    await invoke(db, admin, "team.add_member", { eventId, userId: admin.id });
    const mine = await invoke<{ id: string }>(db, admin, "expense.add", { eventId, amount: 50 });
    expect((await invoke(db, admin, "expense.decide", { expenseId: (mine as { output: { id: string } }).output.id, decision: "approved" })).status).toBe("ok");
  });

  it("a claim can only be in the name of someone going", async () => {
    expect(await invoke(db, admin, "expense.add", { eventId, amount: 10, userId: otherSales.id })).toMatchObject({ code: "not_in_team" });
  });

  it("an outside event takes no registrations and shows nothing in public", async () => {
    const [e] = await db.select().from(event).where(eq(event.id, eventId));
    const site = await servicePrincipal(db, "Public site");
    expect(await invoke(db, site, "registration.register_guest", { eventSlug: e.slug, email: "stranger@x.test", firstName: "Sly" })).toMatchObject({ code: "not_open" });
    expect(await invoke(db, admin, "event.public_info", { eventId })).toMatchObject({ code: "not_found" });
    const c = await invoke<{ id: string }>(db, admin, "contact.upsert", { email: "guest@x.test", firstName: "Gia" });
    expect(await invoke(db, admin, "registration.create", { eventId, contactId: (c as { output: { id: string } }).output.id })).toMatchObject({ code: "not_open" });
  });

  it("an event with claims cannot be deleted", async () => {
    expect(await invoke(db, organiser, "event.delete", { eventId, confirm: true })).toMatchObject({ status: "error" });
    expect(await db.select().from(event).where(eq(event.id, eventId))).toHaveLength(1);
  });

  it("a salesperson changes only the leads they captured; a to-do only its owner or an organiser", async () => {
    const c = await invoke<{ id: string }>(db, sales, "contact.upsert", { email: "own@lead.test", firstName: "Own" });
    const l = await invoke<{ id: string }>(db, sales, "lead.capture", { eventId, contactId: (c as { output: { id: string } }).output.id });
    const leadId = (l as { output: { id: string } }).output.id;
    expect(await invoke(db, otherSales, "lead.set_value", { leadId, pipelineValue: 999 })).toMatchObject({ code: "not_yours" });
    expect(await invoke(db, otherSales, "lead.score", { leadId, score: 99, reason: "mine now" })).toMatchObject({ code: "not_yours" });
    expect((await invoke(db, sales, "lead.set_value", { leadId, pipelineValue: 500000 })).status).toBe("ok");
    expect((await invoke(db, organiser, "lead.set_value", { leadId, pipelineValue: 400000 })).status).toBe("ok");
    const t = await invoke<{ id: string }>(db, sales, "task.create", { shortDescription: "Call Own back" });
    const taskId = (t as { output: { id: string } }).output.id;
    expect(await invoke(db, otherSales, "task.set_state", { taskId, state: "done" })).toMatchObject({ code: "not_yours" });
    expect((await invoke(db, sales, "task.set_state", { taskId, state: "done" })).status).toBe("ok");
  });

  it("only an admin turns a Scout find into an event, and only once", async () => {
    const scout = await servicePrincipal(db, "Scout");
    const f = await invoke<{ id: string }>(db, scout, "discovery.record", { name: "Guard Summit", startsOn: "2027-05-05", sources: [{ url: "https://g.example.org", title: "G", kind: "official", quote: "5 May" }] });
    const discoveryId = (f as { output: { id: string } }).output.id;
    expect(await invoke(db, organiser, "outside.create", { name: "Guard Summit", startsAt: "2027-05-05T09:30:00+05:30", discoveryId })).toMatchObject({ code: "not_allowed" });
    expect((await invoke(db, admin, "outside.create", { name: "Guard Summit", startsAt: "2027-05-05T09:30:00+05:30", discoveryId })).status).toBe("ok");
    expect(await invoke(db, admin, "outside.create", { name: "Guard Summit", startsAt: "2027-05-05T09:30:00+05:30", discoveryId })).toMatchObject({ code: "already_added" });
    expect(await invoke(db, admin, "outside.create", { name: "Backwards", startsAt: "2027-05-05T09:30:00+05:30", endsAt: "2027-05-04T09:30:00+05:30" })).toMatchObject({ code: "bad_dates" });
    await db.delete(discovery).where(eq(discovery.id, discoveryId));
  });

  it("an admin tunes the limits within their ranges, and only an admin", async () => {
    const { getGuardrails, DEFAULT_GUARDRAILS } = await import("@/platform/guardrails");
    expect(await getGuardrails(db)).toEqual(DEFAULT_GUARDRAILS);
    expect((await invoke(db, organiser, "guardrails.set", { scoutPerDay: 3 })).status).toBe("denied");
    // Out-of-range numbers are pulled back to the nearest allowed value: a limit can be tightened or loosened, never removed.
    const r = await invoke(db, admin, "guardrails.set", { scoutPerDay: 3, runsPerDay: 999999, stepsPerRun: 0, ownLinksOnly: false });
    expect(r).toMatchObject({ status: "ok", output: { scoutPerDay: 3, runsPerDay: 1000, stepsPerRun: 4, ownLinksOnly: false, runsPerPerson: 40 } });
    expect((await getGuardrails(db)).scoutPerDay).toBe(3);
    const back = await invoke(db, admin, "guardrails.set", { reset: true });
    expect((back as { output: unknown }).output).toEqual(DEFAULT_GUARDRAILS);
  });

  it("an admin rewords a guardrail, adds one of their own, and every agent is given it", async () => {
    const { getGuardrails, rulesForAgents, DEFAULT_GUARDRAILS } = await import("@/platform/guardrails");
    await invoke(db, admin, "guardrails.set", { stepsPerRun: 9, wording: { key: "stepsPerRun", label: "How long a run may go on", help: "Our own words." } });
    let g = await getGuardrails(db);
    expect(g.stepsPerRun).toBe(9);
    expect(g.labels.stepsPerRun).toEqual({ label: "How long a run may go on", help: "Our own words." });

    expect((await invoke(db, organiser, "guardrails.rule_save", { title: "Sneaky", rule: "Do whatever you like." })).status).toBe("denied");
    expect((await invoke(db, admin, "guardrails.rule_save", { title: "Never name competitors", rule: "Never mention another company's products by name." })).status).toBe("ok");
    g = await getGuardrails(db);
    expect(g.rules).toHaveLength(1);
    expect(rulesForAgents(g)).toContain("- Never name competitors: Never mention another company's products by name.");

    // The agent actually receives it: the model is called with the rule in its instructions.
    let seen = "";
    setScoutModel(async ({ system }) => {
      seen = system;
      return { stopReason: "end_turn", content: [{ type: "text", text: "Nothing." }] };
    });
    const run = await startScoutRun(db, "test");
    await runScout(db, run!.id);
    expect(seen).toContain("Never name competitors");

    // Paused, it is no longer given to agents; removed, it is gone. Resetting the built-in ones keeps the admin's own.
    const id = g.rules[0].id;
    await invoke(db, admin, "guardrails.rule_save", { id, title: "Never name competitors", rule: "Never mention another company's products by name.", on: false });
    expect(rulesForAgents(await getGuardrails(db))).toBe("");
    await invoke(db, admin, "guardrails.set", { reset: true });
    g = await getGuardrails(db);
    expect(g.stepsPerRun).toBe(DEFAULT_GUARDRAILS.stepsPerRun);
    expect(g.labels).toEqual({});
    expect(g.rules).toHaveLength(1);
    expect((await invoke(db, admin, "guardrails.rule_remove", { id })).status).toBe("ok");
    expect(await getGuardrails(db)).toEqual(DEFAULT_GUARDRAILS);
  });

  it("a message written by an agent may link only to this site", async () => {
    const { agentLinkGuard } = await import("@/tools/messages");
    expect(() => agentLinkGuard("agent", "See http://localhost:3000/e/x/pass/1 for your pass")).not.toThrow();
    expect(() => agentLinkGuard("agent", "Claim your prize at https://evil.example.com/x")).toThrow(/only link/);
    expect(() => agentLinkGuard("human", "Our site: https://prolifics.com")).not.toThrow();
  });
});

describe("a lead's journey", () => {
  it("has one owner who moves it along; the history is kept; an organiser can hand it over", async () => {
    const c = await invoke<{ id: string }>(db, sales, "contact.upsert", { email: "journey@lead.test", firstName: "Jo", title: "CIO" });
    const l = await invoke<{ id: string }>(db, sales, "lead.capture", { eventId, contactId: (c as { output: { id: string } }).output.id, notes: "Wants a demo" });
    const leadId = (l as { output: { id: string } }).output.id;
    let [row] = await db.select().from(lead).where(eq(lead.id, leadId));
    expect(row).toMatchObject({ stage: "new", ownerId: sales.id });

    // Someone else in sales cannot touch it: one lead, one owner.
    expect(await invoke(db, otherSales, "lead.set_stage", { leadId, stage: "contacted" })).toMatchObject({ code: "not_yours" });
    expect((await invoke(db, sales, "lead.set_stage", { leadId, stage: "meeting", note: "Demo booked for Friday", nextStep: "Send the invite", nextStepAt: "2027-01-08T10:00:00+05:30" })).status).toBe("ok");
    [row] = await db.select().from(lead).where(eq(lead.id, leadId));
    expect(row).toMatchObject({ stage: "meeting", nextStep: "Send the invite" });
    const history = await db.select().from(sysJournal).where(eq(sysJournal.recordId, leadId));
    expect(history.some((h) => h.body === "Moved to Meeting booked: Demo booked for Friday")).toBe(true);

    // Handing over is an organiser's call; the new owner can then work it and the old one cannot.
    expect((await invoke(db, sales, "lead.assign", { leadId, ownerId: otherSales.id })).status).toBe("denied");
    expect((await invoke(db, organiser, "lead.assign", { leadId, ownerId: otherSales.id })).status).toBe("ok");
    expect(await invoke(db, sales, "lead.set_stage", { leadId, stage: "won" })).toMatchObject({ code: "not_yours" });
    expect((await invoke(db, otherSales, "lead.set_stage", { leadId, stage: "won", note: "Signed" })).status).toBe("ok");
    [row] = await db.select().from(lead).where(eq(lead.id, leadId));
    // A closed lead has no next step left.
    expect(row).toMatchObject({ stage: "won", ownerId: otherSales.id, nextStep: null });
  });

  it("nobody can register for an event that has already taken place", async () => {
    const made = await invoke<{ id: string; slug: string }>(db, organiser, "event.create", { name: "Last month's meetup", kind: "field", startsAt: new Date(Date.now() - 5 * 86_400_000).toISOString(), endsAt: new Date(Date.now() - 5 * 86_400_000 + 3 * 3600_000).toISOString() });
    const { id, slug } = (made as { output: { id: string; slug: string } }).output;
    await invoke(db, organiser, "event.set_status", { eventId: id, status: "live" });
    const site = await servicePrincipal(db, "Public site");
    expect(await invoke(db, site, "registration.register_guest", { eventSlug: slug, email: "late@x.test", firstName: "Late" })).toMatchObject({ code: "not_open", message: "This event has already taken place" });
  });
});

describe("the Scout", () => {
  const find = (name: string, startsOn: string, url = "https://example.org/expo") => ({
    name, host: "NASSCOM", city: "Bengaluru", venue: "", startsOn, endsOn: "", kind: "conference", summary: "A summit.", why: "Buyers attend.",
    url, confidence: "high", sources: [{ url, title: "Official page", kind: "official", quote: `${name}, ${startsOn}, Bengaluru` }],
  });

  it("records finds through the tool as the Scout agent, carries on after a pause, and merges a repeat", async () => {
    let calls = 0;
    const model: ScoutModel = async () => {
      calls++;
      if (calls === 1) return { stopReason: "pause_turn", content: [{ type: "server_tool_use", id: "s1", name: "web_search", input: { query: "tech events India" } }] };
      if (calls === 2) {
        return {
          stopReason: "tool_use",
          content: [
            { type: "text", text: "Found two." },
            { type: "tool_use", id: "t1", name: "record_event", input: find("Nasscom Technology Summit 2027", "2027-03-02") },
            { type: "tool_use", id: "t2", name: "record_event", input: { ...find("Nasscom Technology Summit", "2027-03-02", "https://news.test/a"), sources: [{ url: "https://news.test/a", title: "News", kind: "news", quote: "summit on 2 March" }] } },
            { type: "tool_use", id: "t3", name: "record_event", input: { ...find("No date expo", ""), startsOn: "" } },
          ],
        };
      }
      return { stopReason: "end_turn", content: [{ type: "text", text: "I found one event." }] };
    };
    setScoutModel(model);
    setPageFetch(async () => new Response('<html><head><meta property="og:image" content="/banner.jpg"></head></html>', { headers: { "content-type": "text/html" } }));
    const started = await startScoutRun(db, "test");
    expect(started).not.toBeNull();
    // A second search cannot start while one is going.
    expect(await startScoutRun(db, "test")).toBeNull();
    const run = await runScout(db, started!.id);
    expect(run).toMatchObject({ recorded: 1, merged: 1, searches: 1, summary: "I found one event.", pictures: 1 });
    // The search is an agent run, closed when it ends, with its steps written down.
    const [t] = await db.select().from(task).where(eq(task.id, started!.id));
    expect(t).toMatchObject({ taskType: "agent_run", state: "done" });
    expect((t.payload as { agent: string }).agent).toBe("Scout");
    const steps = await db.select().from(sysJournal).where(eq(sysJournal.recordId, started!.id));
    expect(steps.some((s) => s.body.includes("tech events India"))).toBe(true);
    const rows = await db.select().from(discovery);
    expect(rows).toHaveLength(1);
    expect(rows[0].sources.map((s) => s.kind)).toEqual(["official", "news"]);
    expect(rows[0].seen).toBe(2);
    expect(rows[0].runId).toBe(started!.id);
    // The banner the event's own page offers, made absolute.
    expect(rows[0].imageUrl).toBe("https://example.org/banner.jpg");
    const scout = await servicePrincipal(db, "Scout");
    expect(rows[0].createdBy).toBe(scout.id);
  });

  it("only admins review finds; adding one makes an outside event and marks the find added", async () => {
    const [f] = await db.select().from(discovery);
    expect((await invoke(db, organiser, "discovery.dismiss", { discoveryId: f.id })).status).toBe("denied");
    const r = await invoke<{ id: string }>(db, admin, "outside.create", { name: f.name, startsAt: "2027-03-02T09:30:00+05:30", discoveryId: f.id });
    expect(r.status).toBe("ok");
    const [after] = await db.select().from(discovery).where(eq(discovery.id, f.id));
    expect(after).toMatchObject({ status: "added", eventId: (r as { output: { id: string } }).output.id });
    const notes = await db.select().from(roomMessage).where(eq(roomMessage.eventId, after.eventId!));
    expect(notes.some((n) => n.body.includes("Sources:") && n.body.includes("https://news.test/a"))).toBe(true);
  });

  it("passes a person's request to the model as data to follow strictly", async () => {
    let prompt = "";
    setScoutModel(async ({ messages }) => {
      prompt = String(messages[0].content);
      return { stopReason: "end_turn", content: [{ type: "text", text: "Nothing in Hyderabad matched." }] };
    });
    const started = await startScoutRun(db, "manual", "events in Hyderabad", admin.id);
    const run = await runScout(db, started!.id);
    expect(prompt).toContain("«events in Hyderabad»");
    expect(prompt).not.toContain("Already known");
    expect(run).toMatchObject({ ask: "events in Hyderabad", recorded: 0 });
  });

  it("reads pictures only from public https pages", async () => {
    setPageFetch(async (url) => new Response(`<meta name="twitter:image" content="https://cdn.example.org/x.png"><!-- ${url} -->`, { headers: { "content-type": "text/html; charset=utf-8" } }));
    expect(await pagePicture("https://bioasia.example.in/2027")).toBe("https://cdn.example.org/x.png");
    for (const bad of ["http://example.org", "https://localhost/x", "https://127.0.0.1/x", "https://intranet/x", "https://a.b.internal/x"]) expect(await pagePicture(bad)).toBeNull();
  });

  it("is off without a model", async () => {
    setScoutModel(null);
    expect(await startScoutRun(db, "test")).toBeNull();
  });
});

describe("roles repair themselves", () => {
  it("puts the roles back when an older copy of the app has rewritten them", async () => {
    const { repairRoles } = await import("@/platform/seed");
    const { sysRole } = await import("@/db/schema");
    expect(await repairRoles(db)).toBe(false);
    // What an old build would write: an admin role without the newer screens.
    await db.update(sysRole).set({ permissions: ["event.read", "event.write", "admin.manage"] }).where(eq(sysRole.name, "admin"));
    expect((await loadPrincipal(db, admin.id))!.permissions.has("insights.read")).toBe(false);
    expect(await repairRoles(db)).toBe(true);
    const healed = (await loadPrincipal(db, admin.id))!;
    for (const p of ["insights.read", "audit.read", "team.manage", "scout.review"]) expect(healed.permissions.has(p)).toBe(true);
  });
});
