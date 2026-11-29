import { signInAction } from "@/app/actions";
import { currentPrincipal } from "@/lib/session";
import { currentSlot, go } from "@/lib/slot-server";
import { Brand } from "@/components/brand";

export const dynamic = "force-dynamic";

export default async function SignIn({ searchParams }: { searchParams: Promise<{ notice?: string; ok?: string }> }) {
  if (await currentPrincipal()) await go("/");
  const slot = await currentSlot();
  const { notice, ok } = await searchParams;
  return (
    <div className="center">
      <div className="card">
        <div className="pro-line" style={{ margin: "-6px 0 26px" }} />
        <Brand size="lg" tagline />
        <span className="kind" style={{ display: "block", margin: "14px 0 4px" }}>For the organising team</span>
        <p className="muted" style={{ margin: "0 0 22px" }}>Your events, run with a team of agents you stay in charge of.</p>
        {slot > 0 && <div className="notice quiet">This tab signs in on its own. Anyone signed in in your other tabs stays signed in.</div>}
        {notice && <div className="notice">{notice}</div>}
        {ok && <div className="notice good">{ok}</div>}
        <form action={signInAction} className="stack">
          <label>Email<input name="email" type="email" autoComplete="username" required autoFocus /></label>
          <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
          <button type="submit">Sign in</button>
        </form>
        <p className="small" style={{ margin: "16px 0 0" }}><a href="/reset">Forgot your password?</a></p>
        <p className="small muted" style={{ margin: "18px 0 0", paddingTop: 16, borderTop: "1px solid var(--rule-soft)" }}>Attending an event? <a href="/my">See your events and passes</a>. This page is for the organising team.</p>
      </div>
    </div>
  );
}
