"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Re-reads the page's data every few seconds while it is on screen, without reloading the browser.
 * Stops the moment the person moves to another screen, unlike a <meta http-equiv="refresh">,
 * which the browser keeps obeying after in-app navigation and which reloads the whole site.
 */
export function LiveRefresh({ every = 3000 }: { every?: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, every);
    return () => clearInterval(timer);
  }, [router, every]);
  return null;
}
