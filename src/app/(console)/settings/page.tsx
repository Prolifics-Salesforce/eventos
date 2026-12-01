import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { count, desc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { sysApiKey, sysUser, webhook } from "@/db/schema";
import { apiKeyCreateAction, apiKeyRevokeAction, erasePersonAction, playbookAction, webhookCreateAction, webhookRemoveAction } from "@/app/actions";
import { lockSettingsAction, unlockSettingsAction } from "@/app/settings-actions";
import Link from "@/components/slot";
import { requirePrincipal } from "@/lib/session";
import { here } from "@/lib/slot-server";
import { settingsUnlocked, UNLOCK_MINUTES } from "@/lib/unlock";
import { DEFAULT_TIMEZONE } from "@/lib/when";
import { describeTable, hubspotEnabled, hubspotStatus, hubspotTableId } from "@/platform/hubspot";
import { getProperty } from "@/platform/properties";

export const dynamic = "force-dynamic";

const ico = (d: ReactNode) => <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{d}</svg>;
const I = {
  web: ico(<><circle cx="10" cy="10" r="7" /><path d="M3 10h14M10 3c2.2 2 2.2 12 0 14M10 3c-2.2 2-2.2 12 0 14" /></>),
  book: ico(<><path d="M4 4.500A1.500 1.500 0 0 1 5.500 3H16v12H5.500A1.500 1.500 0 0 0 4 16.500z" /><path d="M4 16.500A1.500 1.500 0 0 0 5.500 18H16M8 7h5" /></>),
  plug: ico(<><path d="M7 3v4M13 3v4M5 7h10v3a5 5 0 0 1-10 0zM10 15v2.500" /></>),
  key: ico(<><circle cx="7" cy="12.500" r="3.500" /><path d="m9.500 10 7-7M13.500 6l2 2" /></>),
  shield: ico(<><path d="M10 2.500 4 5v4.500c0 4 2.600 6.800 6 8 3.400-1.200 6-4 6-8V5z" /><path d="m7.500 10 2 2 3.500-4" /></>),
  lock: ico(<><rect x="4.500" y="9" width="11" height="8" rx="2" /><path d="M7 9V6.500a3 3 0 0 1 6 0V9" /></>),
};
const ROLE_LABEL: Record<string, string> = { id: "Event number", name: "Name", slug: "Address", location: "Venue, or Online", summary: "First two sentences", body: "Description", start: "Starts", end: "Ends", image: "Banner", registration: "Registration page", status: "Upcoming / Closed", type: "Event / Webinar" };

/** A web address with everything but its site hidden, for when sensitive details are locked. */
function masked(url: string): string {
  try {
    return `${new URL(url).host}/••••••`;
  } catch {
    return "••••••";
  }
}

export default async function Settings({ searchParams }: { searchParams: Promise<{ notice?: string; ok?: string }> }) {
  const { notice, ok } = await searchParams;
  const me = await requirePrincipal();
  if (!me.permissions.has("admin.manage")) return <><div className="head"><div><h1>Settings</h1></div></div><div className="notice quiet">Only an administrator can see or change these settings.</div></>;
  const db = await getDb();
  const open = await settingsUnlocked(me.id);
  const hubspotOn = hubspotEnabled();
  const [playbook, hooks, keys, [{ n: people }], sync] = await Promise.all([
    getProperty(db, "playbook"),
    db.select().from(webhook).orderBy(desc(webhook.createdAt)),
    db.select({ k: sysApiKey, owner: sysUser.name }).from(sysApiKey).leftJoin(sysUser, eq(sysUser.id, sysApiKey.userId)).orderBy(desc(sysApiKey.createdAt)),
    db.select({ n: count() }).from(sysUser).where(eq(sysUser.kind, "human")),
    hubspotOn ? hubspotStatus(db) : null,
  ]);
  // The table's layout is read from HubSpot only while the details are unlocked.
  const table = hubspotOn && open
    ? await describeTable().then((t) => ({ ok: true as const, t }), (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
    : null;
  const secret = ok === "Connected" || ok === "Key created" ? (await cookies()).get("eventos_flash")?.value : undefined;
  const at = (iso: string) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: DEFAULT_TIMEZONE }).format(new Date(iso));
  const liveKeys = keys.filter((k) => !k.k.revokedAt).length;
  return (
    <div className="sx">
      <div className="head">
        <div><h1>Settings</h1><p className="muted">How your organisation works here, and which other systems are connected. Administrators only.</p></div>
        {open
          ? <form action={lockSettingsAction}><button type="submit" className="ghost sx-lockbtn">{I.lock} Hide sensitive details</button></form>
          : <span className="pill sx-locked">{I.lock} Sensitive details hidden</span>}
      </div>
      {notice && <div className="notice">{notice}</div>}
      {ok && <div className="notice good">{ok}</div>}
      {secret && <div className="notice quiet sx-once">{ok === "Key created" ? "Your new key, shown once. Copy it now; it cannot be shown again:" : "Signing secret, shown once. Copy it into the receiving system now:"} <code>{secret}</code></div>}

      <div className="sx-layout">
        <nav className="sx-nav" aria-label="Sections">
          <a href="#website">{I.web}Website</a>
          <a href="#playbook">{I.book}Agent playbook</a>
          <a href="#connections">{I.plug}Connections <small>{hooks.length || ""}</small></a>
          <a href="#keys">{I.key}API keys <small>{liveKeys || ""}</small></a>
          <a href="#privacy">{I.shield}Privacy</a>
          <Link href="/team">People and roles <small>{people}</small></Link>
          <Link href="/agents">Agent limits</Link>
        </nav>

        <div className="sx-main">
          {/* ───── website ───── */}
          <section className="sx-card" id="website">
            <header><span className="sx-ico">{I.web}</span><div><h2>Website</h2><p>Live and closed events are published to the website on their own, and changes made there come back here.</p></div>
              <span className={`pill ${!hubspotOn ? "" : sync?.lastError ? "failed" : "live"}`}>{!hubspotOn ? "not connected" : sync?.lastError ? "needs attention" : "connected"}</span></header>
            {!hubspotOn ? <p className="muted small">Not connected. The person who hosts this site adds the connection key in the hosting settings.</p> : (
              <>
                <dl className="sx-facts">
                  <div><dt>Last in step</dt><dd>{sync?.lastSync ? at(sync.lastSync) : "Not yet"}</dd></div>
                  <div><dt>How often</dt><dd>About once a minute</dd></div>
                  <div><dt>Connected table</dt><dd>{open ? <code>{hubspotTableId()}</code> : <span className="sx-mask">•••• {hubspotTableId().slice(-2)}</span>}</dd></div>
                  <div><dt>Connection key</dt><dd><span className="sx-mask">Kept on the server, never shown</span></dd></div>
                </dl>
                {sync?.lastError && <div className="notice">Last problem, {at(sync.lastError.at)}: {open ? sync.lastError.message : "unlock the details below to read it."}</div>}
                <p className="small"><Link href="/activity?view=hubspot">Sync history and “Sync now”</Link></p>
                {open ? (
                  table && !table.ok ? <div className="notice">Could not read the table: {table.error}</div> : table && table.ok ? (
                    <details className="sx-more" open>
                      <summary>How the table's columns are used <small>{table.t.columns.filter((c) => c.role).length} of {table.t.columns.length} in use</small></summary>
                      <table className="list"><thead><tr><th>Column</th><th>Type</th><th>Holds</th></tr></thead>
                        <tbody>{table.t.columns.map((c) => <tr key={c.name}><td>{c.label} <span className="small faint">{c.name}</span></td><td className="small muted">{c.type}</td><td className="small">{c.role ? ROLE_LABEL[c.role] : <span className="faint">not used</span>}</td></tr>)}</tbody>
                      </table>
                    </details>
                  ) : null
                ) : <Locked what="the connected table, how its columns are used, and the full addresses under Connections" />}
              </>
            )}
          </section>

          {/* ───── playbook ───── */}
          <section className="sx-card" id="playbook">
            <header><span className="sx-ico">{I.book}</span><div><h2>Agent playbook</h2><p>Your organisation's own rules, read by every agent before it works: brand voice, naming, what may never be promised.</p></div></header>
            <form action={playbookAction} className="stack">
              <textarea name="text" rows={10} defaultValue={playbook ?? ""} placeholder={"How we write: plain, warm, no exclamation marks. Sign emails as The Events Team.\nNaming: City + Audience + Format, for example Chennai CXO Dinner.\nNever promise pricing or dates in a follow-up.\nEvery field event needs a registration target and a budget before it goes live."} />
              <div className="actions"><button type="submit" className="primary">Save playbook</button><span className="small faint">Plain language works best. The built-in guardrails on the Agents screen apply whatever is written here.</span></div>
            </form>
          </section>

          {/* ───── connections ───── */}
          <section className="sx-card" id="connections">
            <header><span className="sx-ico">{I.plug}</span><div><h2>Connections</h2><p>Send registrations, check-ins and leads to a CRM or a data warehouse as they happen. Each delivery is signed, and retried if the receiver is down.</p></div><span className="pill">{hooks.length} connected</span></header>
            {hooks.length > 0 && (
              <div className="sx-list">{hooks.map((h) => (
                <div key={h.id}>
                  <span className="grow"><b>{open ? h.url : masked(h.url)}</b><span className="small muted">{h.events.length > 3 && !open ? `${h.events.length} kinds of event` : h.events.join(", ")}</span></span>
                  <form action={webhookRemoveAction}><input type="hidden" name="webhookId" value={h.id} /><button className="ghost" type="submit">Disconnect</button></form>
                </div>
              ))}</div>
            )}
            {!open && hooks.length > 0 && !hubspotOn && <Locked what="the full addresses your data is sent to" />}
            <details className="sx-more" open={hooks.length === 0}>
              <summary>Connect another system</summary>
              <form action={webhookCreateAction} className="stack">
                <label>Address to send to<input name="url" type="url" required placeholder="https://hooks.example.com/events" autoComplete="off" /></label>
                <label>Which events, separated by spaces. Use * for everything.<input name="events" defaultValue="registration.created checkin.confirmed lead.captured lead.scored" /></label>
                <div><button type="submit" className="primary">Connect</button></div>
              </form>
            </details>
          </section>

          {/* ───── api keys ───── */}
          <section className="sx-card" id="keys">
            <header><span className="sx-ico">{I.key}</span><div><h2>API keys</h2><p>A key lets another program work here as you, with your role. Everything it does is recorded in Activity under your name. A key is shown once, when it is made.</p></div><span className="pill">{liveKeys} in use</span></header>
            {keys.length > 0 && (
              <div className="sx-list">{keys.map(({ k, owner }) => (
                <div key={k.id} className={k.revokedAt ? "off" : ""}>
                  <span className="grow"><b>{k.name}</b><span className="small muted">Acts as {owner ?? "someone removed"} · made {new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" }).format(k.createdAt)}</span></span>
                  {k.revokedAt ? <span className="pill">revoked</span> : <form action={apiKeyRevokeAction}><input type="hidden" name="keyId" value={k.id} /><button className="ghost" type="submit">Revoke</button></form>}
                </div>
              ))}</div>
            )}
            <form action={apiKeyCreateAction} className="row" style={{ marginTop: 14 }}>
              <label style={{ flex: 1 }}>What is the new key for?<input name="name" required minLength={2} maxLength={80} placeholder="CRM sync" /></label>
              <button type="submit" className="primary">Create a key</button>
            </form>
          </section>

          {/* ───── privacy ───── */}
          <section className="sx-card danger" id="privacy">
            <header><span className="sx-ico">{I.shield}</span><div><h2>A person's data</h2><p>For when someone asks what you hold about them, or asks to be removed. Find them by the email they registered with.</p></div></header>
            <div className="sx-two">
              <form action={await here("/settings/person")} method="post" className="stack">
                <h3>Give them a copy</h3>
                <label>Email<input name="email" type="email" required autoComplete="off" /></label>
                <div><button type="submit" className="ghost">Download their data</button></div>
              </form>
              <form action={erasePersonAction} className="stack sx-erase">
                <h3>Remove them for good</h3>
                <label>Email<input name="email" type="email" required autoComplete="off" /></label>
                <label className="check"><input type="checkbox" name="confirm" required /> Remove this person, their registrations, leads, survey answers, messages and notes. This cannot be undone.</label>
                <div><button type="submit" className="danger">Remove this person</button></div>
              </form>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

/** What stands in place of sensitive details until the admin confirms their password. */
function Locked({ what }: { what: string }) {
  return (
    <form action={unlockSettingsAction} className="sx-unlock">
      <span className="sx-ico">{I.lock}</span>
      <div className="grow"><b>Hidden for safety</b><span className="small muted">Confirm your password to see {what}, for {UNLOCK_MINUTES} minutes. Each time is recorded in Activity.</span></div>
      <input name="password" type="password" required autoComplete="current-password" placeholder="Your password" aria-label="Your password" />
      <button type="submit" className="primary">Show</button>
    </form>
  );
}
