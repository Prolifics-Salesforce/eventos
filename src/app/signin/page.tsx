import { signInAction } from "@/app/actions";
import { currentPrincipal } from "@/lib/session";
import { go } from "@/lib/slot-server";
import { Brand } from "@/components/brand";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in" };

/** Sign in for the team: the mark, email, password, and a way back in if the password is forgotten. Nothing else. */
export default async function SignIn({ searchParams }: { searchParams: Promise<{ notice?: string; ok?: string }> }) {
  if (await currentPrincipal()) await go("/");
  const { notice, ok } = await searchParams;
  return (
    <div className="auth">
      <main className="pane">
        <div className="mark"><Brand size="xl" /></div>
        {notice && <div className="notice">{notice}</div>}
        {ok && <div className="notice good">{ok}</div>}
        <form action={signInAction} className="stack">
          <label>Email<input name="email" type="email" autoComplete="username" required autoFocus /></label>
          <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
          <button type="submit">Sign in</button>
        </form>
        <a className="forgot small" href="/reset">Forgot your password?</a>
      </main>
      <div className="art" aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/signin-art.svg" alt="" />
      </div>
    </div>
  );
}
