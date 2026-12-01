import { cookies } from "next/headers";
import { getDb } from "@/db/client";
import { readToken } from "@/platform/properties";

export const UNLOCK_COOKIE = "eventos_unlock";
export const UNLOCK_MINUTES = 10;

/** Whether this admin confirmed their password in the last few minutes, so sensitive settings may be shown. */
export async function settingsUnlocked(userId: string): Promise<boolean> {
  const value = (await cookies()).get(UNLOCK_COOKIE)?.value;
  if (!value) return false;
  const id = await readToken(await getDb(), "settings-unlock", value);
  if (!id) return false;
  const [who, until] = id.split("_");
  return who === userId && Number(until) > Date.now();
}
