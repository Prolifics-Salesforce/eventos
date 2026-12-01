import type { ReactNode } from "react";
import "@fontsource-variable/bricolage-grotesque/wdth.css";
import "@fontsource-variable/instrument-sans/wght.css";
import "./globals.css";
import { THEME_SCRIPT } from "@/components/theme-toggle";
import { RAIL_SCRIPT } from "@/components/rail-toggle";

export const metadata = { title: { default: "Prolifics Events", template: "%s · Prolifics Events" }, description: "Events by Prolifics: invitations, registration, check-in and follow-up in one place." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT + ";" + RAIL_SCRIPT }} /></head>
      <body>{children}</body>
    </html>
  );
}
