import { changePasswordAction, signOutAction } from "@/app/actions";
import { requirePrincipal, roleLabel } from "@/lib/session";
import { currentSlot, freeSlot } from "@/lib/slot-server";
import { slotPrefix } from "@/lib/slot";

export default async function Account({ searchParams }: { searchParams: Promise<{ notice?: string; ok?: string }> }) {
  const { notice, ok } = await searchParams;
  const me = await requirePrincipal();
  const [slot, spare] = await Promise.all([currentSlot(), freeSlot()]);
  return (
    <>
      <div className="head"><div><h1>{me.name}</h1><div className="muted">Your account. You are signed in to the organising team as {roleLabel(me).toLowerCase() === "admin" ? "an" : roleLabel(me) === "Organiser" ? "an" : "a"} <b>{roleLabel(me).toLowerCase()}</b>.</div></div><form action={signOutAction}><button type="submit" className="ghost">Sign out</button></form></div>
      {notice && <div className="notice">{notice}</div>}
      {ok && <div className="notice good">{ok}</div>}
      <div className="card" style={{ maxWidth: 460 }}>
        <h2>Several accounts at once</h2>
        <p className="small muted" style={{ marginTop: 0 }}>Each tab can be signed in as a different person: admin here, the door desk in another, an organiser in a third. Signing in or out in one tab leaves the others as they are. {slot > 0 ? `This tab is account ${slot + 1}.` : "This tab is your first account."}</p>
        {spare ? <a className="button" href={`${slotPrefix(spare)}/signin`} target="_blank" rel="noopener">Sign in as someone else in a new tab</a> : <p className="small faint">All {9} tabs are in use. Sign out in one to free it.</p>}
      </div>
      <div className="card" style={{ maxWidth: 460 }}>
        <h2>Change password</h2>
        <form action={changePasswordAction} className="stack">
          <label>Current password<input name="current" type="password" required autoComplete="current-password" /></label>
          <label>New password, at least 10 characters<input name="password" type="password" required minLength={10} autoComplete="new-password" /></label>
          <button type="submit">Change password</button>
        </form>
      </div>
    </>
  );
}
