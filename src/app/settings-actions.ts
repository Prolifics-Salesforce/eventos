"use server";

import { cookies, headers } from "next/headers";
import { getDb } from "@/db/client";
import { requirePrincipal } from "@/lib/session";
import { go, here } from "@/lib/slot-server";
import { limitClear, limitCount, limitHit } from "@/platform/limits";
import { signedToken } from "@/platform/properties";
import { UNLOCK_COOKIE, UNLOCK_MINUTES } from "@/lib/unlock";
import { invoke } from "@/platform/tools";
import "@/tools";

const COOKIE = UNLOCK_COOKIE;
const MINUTES = UNLOCK_MINUTES;

/** Show the sensitive parts of Settings for ten minutes, after the admin's own password. Recorded in Activity. */
export async function unlockSettingsAction(form: FormData) {
  const me = await requirePrincipal();
  const db = await getDb();
  const key = `unlock:${me.id}`;
  if ((await limitCount(db, key)) >= 5) return go("/settings?notice=" + encodeURIComponent("Too many wrong passwords. Try again in 15 minutes."));
  const result = await invoke(db, me, "settings.unlock", { password: String(form.get("password") ?? "") });
  if (result.status !== "ok") {
    await limitHit(db, key, 15 * 60_000);
    return go("/settings?notice=" + encodeURIComponent(result.status === "error" ? result.message : "You cannot see these details."));
  }
  await limitClear(db, key);
  const secure = (await headers()).get("x-forwarded-proto") === "https" || (process.env.APP_URL ?? "").startsWith("https://");
  (await cookies()).set(COOKIE, await signedToken(db, "settings-unlock", `${me.id}_${Date.now() + MINUTES * 60_000}`), { httpOnly: true, sameSite: "strict", secure, path: await here("/settings"), maxAge: MINUTES * 60 });
  return go("/settings?ok=" + encodeURIComponent(`Sensitive details are shown for ${MINUTES} minutes.`));
}

export async function lockSettingsAction() {
  await requirePrincipal();
  (await cookies()).set(COOKIE, "", { httpOnly: true, sameSite: "strict", path: await here("/settings"), maxAge: 0 });
  return go("/settings?ok=" + encodeURIComponent("Sensitive details are hidden again."));
}
