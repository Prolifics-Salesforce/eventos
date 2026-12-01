"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { deliverSoon } from "@/lib/deliver";
import { requirePrincipal } from "@/lib/session";
import { go } from "@/lib/slot-server";
import { DEFAULT_TIMEZONE, zonedToIso } from "@/lib/when";
import { invoke, type InvokeResult } from "@/platform/tools";
import "@/tools";

const text = (form: FormData, key: string) => {
  const value = String(form.get(key) ?? "").trim();
  return value === "" ? undefined : value;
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

async function back(leadId: string | undefined, result: InvokeResult, ok: string): Promise<never> {
  deliverSoon();
  const path = `/leads/${leadId}`;
  if (result.status !== "ok") return go(`${path}?notice=${encodeURIComponent(explain(result))}`);
  revalidatePath(path);
  return go(`${path}?ok=${encodeURIComponent(ok)}`);
}

/** Move a lead along its journey, say what happened, and set what comes next. */
export async function leadStageAction(form: FormData) {
  const me = await requirePrincipal();
  const leadId = text(form, "leadId");
  const on = text(form, "nextStepOn");
  return back(leadId, await invoke(await getDb(), me, "lead.set_stage", {
    leadId, stage: text(form, "stage"), note: text(form, "note"),
    nextStep: text(form, "nextStep") ?? null, nextStepAt: on ? zonedToIso(`${on}T10:00`, DEFAULT_TIMEZONE) : null,
  }), "Saved");
}

export async function leadAssignAction(form: FormData) {
  const me = await requirePrincipal();
  const leadId = text(form, "leadId");
  return back(leadId, await invoke(await getDb(), me, "lead.assign", { leadId, ownerId: text(form, "ownerId") }), "Handed over");
}

export async function leadNoteAction(form: FormData) {
  const me = await requirePrincipal();
  const leadId = text(form, "leadId");
  return back(leadId, await invoke(await getDb(), me, "note.add", { table: "lead", recordId: leadId, body: text(form, "body") }), "Note added");
}

export async function leadWorthAction(form: FormData) {
  const me = await requirePrincipal();
  const leadId = text(form, "leadId");
  const raw = text(form, "pipelineValue");
  return back(leadId, await invoke(await getDb(), me, "lead.set_value", { leadId, pipelineValue: raw === undefined ? null : Math.round(Number(raw)) }), "Saved");
}
