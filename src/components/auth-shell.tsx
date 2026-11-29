import type { ReactNode } from "react";
import { Brand } from "./brand";

/** The frame of every sign-in screen: the Prolifics Events mark over a white form panel, with the artwork beside it. */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <main className="pane">
        <div className="mark"><Brand size="xl" /></div>
        {children}
      </main>
      <div className="art" aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/signin-art.svg" alt="" />
      </div>
    </div>
  );
}
