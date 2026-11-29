import { NextResponse, type NextRequest } from "next/server";
import { parseSlotPath, SLOT_HEADER } from "@/lib/slot";

/**
 * Serves /t/<n>/… as the same page as /…, telling the app which slot the tab is
 * in. Every request gets the header set here, so a browser cannot choose its
 * own slot by sending one.
 */
export function proxy(request: NextRequest) {
  const parsed = parseSlotPath(request.nextUrl.pathname);
  const headers = new Headers(request.headers);
  headers.set(SLOT_HEADER, String(parsed?.slot ?? 0));
  if (!parsed) return NextResponse.next({ request: { headers } });
  const url = request.nextUrl.clone();
  url.pathname = parsed.rest;
  return NextResponse.rewrite(url, { request: { headers } });
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
