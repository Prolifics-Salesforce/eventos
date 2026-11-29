"use client";

import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import NextLink from "next/link";
import { slotPath } from "@/lib/slot";

const SlotContext = createContext(0);

/** Tells every link inside which sign-in slot this tab is in. Set by the team layouts from the address. */
export function SlotProvider({ slot, children }: { slot: number; children: ReactNode }) {
  return <SlotContext.Provider value={slot}>{children}</SlotContext.Provider>;
}

export const useSlot = () => useContext(SlotContext);

/** A drop-in for next/link that keeps the link inside this tab's slot. */
export default function Link({ href, ...rest }: ComponentProps<typeof NextLink>) {
  const slot = useSlot();
  return <NextLink href={typeof href === "string" ? slotPath(href, slot) : href} {...rest} />;
}
