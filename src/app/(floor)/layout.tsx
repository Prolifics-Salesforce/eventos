import type { ReactNode } from "react";
import { requirePrincipal } from "@/lib/session";
import { SlotProvider } from "@/components/slot";
import { currentSlot } from "@/lib/slot-server";

export const dynamic = "force-dynamic";

/** Screens for the venue floor: one column, big targets, no side navigation. */
export default async function FloorLayout({ children }: { children: ReactNode }) {
  await requirePrincipal();
  return <SlotProvider slot={await currentSlot()}><div className="phone">{children}</div></SlotProvider>;
}
