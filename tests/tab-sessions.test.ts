/** Several team sign-ins in one browser, one per tab. */
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { parseSlotPath, sessionCookieName, SLOT_HEADER, slotFromHeader, slotPath, unslotted } from "@/lib/slot";
import { proxy } from "@/proxy";

describe("the address of a tab's slot", () => {
  it("keeps in-app paths inside the slot, and leaves slot 0 as it was", () => {
    expect(slotPath("/events/abc?tab=guests", 2)).toBe("/t/2/events/abc?tab=guests");
    expect(slotPath("/today", 0)).toBe("/today");
    expect(slotPath("/", 3)).toBe("/t/3");
  });

  it("never puts shared pages, other sites or an already slotted path in a slot", () => {
    for (const path of ["/e/summit", "/e/summit/pass/1", "/my", "/my?tab=profile", "/u/token", "/api/tools", "/reset/abc", "https://example.com/x", "//evil.example/x", "/t/4/today"]) {
      expect(slotPath(path, 2)).toBe(path);
    }
  });

  it("reads a slot back out of an address, and nothing that is not one", () => {
    expect(parseSlotPath("/t/3/events/x")).toEqual({ slot: 3, rest: "/events/x" });
    expect(parseSlotPath("/t/1")).toEqual({ slot: 1, rest: "/" });
    expect(parseSlotPath("/t/9/today")).toBeNull();
    expect(parseSlotPath("/t/0/today")).toBeNull();
    expect(parseSlotPath("/today")).toBeNull();
    expect(parseSlotPath("/tea/1")).toBeNull();
    expect(unslotted("/t/2/team")).toBe("/team");
    expect(unslotted("/team")).toBe("/team");
  });

  it("gives every slot its own cookie, keeping the original name for slot 0", () => {
    expect(sessionCookieName(0)).toBe("eventos_session");
    expect(new Set([0, 1, 2, 3, 8].map(sessionCookieName)).size).toBe(5);
  });

  it("accepts only a real slot number from the header", () => {
    expect(slotFromHeader("4")).toBe(4);
    for (const v of [null, "", "0", "9", "-1", "1.5", "two", "1; drop"]) expect(slotFromHeader(v)).toBe(0);
  });
});

describe("the proxy", () => {
  const run = (path: string, init?: { headers?: Record<string, string> }) => proxy(new NextRequest(new URL(path, "http://localhost:3000"), init));

  it("serves a slotted address as the plain page, telling the app which slot it is", () => {
    const res = run("/t/2/events/abc?tab=guests");
    expect(res.headers.get("x-middleware-rewrite")).toBe("http://localhost:3000/events/abc?tab=guests");
    expect(res.headers.get(`x-middleware-request-${SLOT_HEADER}`)).toBe("2");
  });

  it("marks a plain address as slot 0, and will not let a browser pick its own slot", () => {
    const res = run("/team", { headers: { [SLOT_HEADER]: "5" } });
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    expect(res.headers.get(`x-middleware-request-${SLOT_HEADER}`)).toBe("0");
  });
});
