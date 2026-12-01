import type { LeadStage } from "@/db/schema";

/** How each step of a lead's journey is written on screen. */
export const STAGE_LABEL: Record<LeadStage, string> = { new: "New", contacted: "Contacted", meeting: "Meeting booked", proposal: "Proposal sent", won: "Won", lost: "Lost" };
