import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { and, asc, count, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { contact, event, eventSession, formField, registration, sessionSpeaker } from "@/db/schema";
import { agentsEnabled } from "@/agents/model";
import { Brand } from "@/components/brand";
import { CopyLink } from "@/components/copy-link";
import { FieldInputs } from "@/components/field-inputs";
import { defaultBanner, hueStyle } from "@/components/poster";
import { ThemeToggle } from "@/components/theme-toggle";
import { registerGuestAction } from "@/app/actions";
import { initials } from "@/lib/describe";
import { money } from "@/lib/insights";
import { hasEnded } from "@/lib/when";
import { appUrl } from "@/platform/properties";
import { emailIsSetUp } from "@/tools/portal";

export const dynamic = "force-dynamic";

const ico = (d: string) => <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
const I = {
  when: ico("M4 5.500h12a1 1 0 0 1 1 1V16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6.500a1 1 0 0 1 1-1zM3 9h14M7 3v3.500M13 3v3.500"),
  where: ico("M10 17.500s5.500-4.600 5.500-9a5.500 5.500 0 0 0-11 0c0 4.400 5.500 9 5.500 9zM10 10.500a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"),
  online: ico("M3.500 6h8a1.500 1.500 0 0 1 1.500 1.500v5a1.500 1.500 0 0 1-1.500 1.500h-8A1.500 1.500 0 0 1 2 12.500v-5A1.500 1.500 0 0 1 3.500 6zM13 9l4.500-2.500v7L13 11"),
  ticket: ico("M3 7.500a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1V9a1.500 1.500 0 0 0 0 3v1.500a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V12a1.500 1.500 0 0 0 0-3zM12 6.500v8"),
};

async function load(slug: string) {
  const db = await getDb();
  const [e] = await db.select().from(event).where(eq(event.slug, slug));
  // A draft or archived event does not exist as far as the public is concerned; nor does an outside event, which is the team's own note.
  if (!e || e.status === "draft" || e.status === "archived" || e.origin === "outside") return null;
  return { db, e };
}

/** What a messaging app or a social network shows when the link is pasted: the event's name, date, place and banner. */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const found = await load((await params).slug);
  if (!found) return { title: "Event" };
  const { e } = found;
  const when = e.startsAt ? new Intl.DateTimeFormat("en-IN", { timeZone: e.timezone, weekday: "short", day: "numeric", month: "long", year: "numeric" }).format(e.startsAt) : null;
  const description = [when, e.venue, e.description?.replace(/\s+/g, " ").slice(0, 150)].filter(Boolean).join(" · ");
  const image = new URL(e.coverImageUrl ?? defaultBanner(e.id), appUrl()).toString();
  const url = `${appUrl()}/e/${e.slug}`;
  return {
    title: e.name, description,
    openGraph: { title: e.name, description, url, type: "website", images: [{ url: image }] },
    twitter: { card: "summary_large_image", title: e.name, description, images: [image] },
  };
}

/**
 * An event's own page, open to anyone with the link: what it is, when and where, who is speaking,
 * and the way to register. No sign-in. Registering sends the pass by email.
 */
export default async function PublicEvent({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ notice?: string; done?: string; ref?: string }> }) {
  const { slug } = await params;
  const { notice, done, ref } = await searchParams;
  const found = await load(slug);
  if (!found) notFound();
  const { db, e } = found;
  const [fields, sessions, [taken]] = await Promise.all([
    db.select().from(formField).where(and(eq(formField.eventId, e.id), eq(formField.purpose, "registration"))),
    db.select().from(eventSession).where(eq(eventSession.eventId, e.id)).orderBy(asc(eventSession.startsAt)),
    db.select({ n: count() }).from(registration).where(and(eq(registration.eventId, e.id), inArray(registration.status, ["registered", "attended"]))),
  ]);
  const speakers = sessions.length ? await db.select({ sessionId: sessionSpeaker.sessionId, c: contact }).from(sessionSpeaker).innerJoin(contact, eq(contact.id, sessionSpeaker.contactId)).where(inArray(sessionSpeaker.sessionId, sessions.map((x) => x.id))) : [];
  const people = [...new Map(speakers.map((p) => [p.c.id, p.c])).values()];
  const full = e.capacity != null && taken.n >= e.capacity;
  const left = e.capacity != null ? Math.max(0, e.capacity - taken.n) : null;
  const filled = e.capacity ? Math.min(100, Math.round((taken.n / e.capacity) * 100)) : null;
  const kind = { booth: "Meet us at the stand", field: "You are invited", conference: "Conference" }[e.kind];
  const on = (date: Date, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { timeZone: e.timezone, ...opts }).format(date);
  const clock = (date: Date) => on(date, { hour: "numeric", minute: "2-digit" });
  // Once an event is over nobody can register for it, whether or not someone remembered to close it.
  const over = hasEnded(e);
  const open = e.status === "live" && !over;
  const price = e.ticketPrice && e.ticketPrice > 0 ? money(e.ticketPrice, e.currency) : null;
  const cta = e.requireApproval ? "Ask to join" : full ? "Join the waitlist" : price ? "Reserve my place" : "Register";
  const url = `${appUrl()}/e/${e.slug}`;
  const share = encodeURIComponent(url), words = encodeURIComponent(`${e.name}${e.startsAt ? `, ${on(e.startsAt, { day: "numeric", month: "long" })}` : ""}`);
  const ms = e.startsAt ? e.startsAt.getTime() - Date.now() : null;
  const countdown = ms == null || !open ? null : ms <= 0 ? "Happening now" : ms < 86_400_000 ? `Starts in ${Math.max(1, Math.ceil(ms / 3600_000))} hours` : `${Math.ceil(ms / 86_400_000)} days to go`;
  const heading = e.status === "cancelled" ? "Cancelled" : done ? "You're in" : over ? "This event has ended" : e.status === "closed" ? "Registration closed" : e.requireApproval ? "Ask for a place" : full ? "Join the waitlist" : "Register";

  return (
    <div className="hue pe-page" style={hueStyle(e.id)}>
      <header className="pe-top">
        <Brand size="sm" />
        <span className="pe-top-right">{open && !done && <a className="button primary" href="#register">{cta}</a>}<ThemeToggle /></span>
      </header>

      <section className="pe-hero">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={e.coverImageUrl ?? defaultBanner(e.id)} alt="" referrerPolicy="no-referrer" />
        <div className="pe-hero-shade" />
        <div className="pe-hero-in">
          <p className="pe-kicker">{kind}{e.hostName ? ` · hosted by ${e.hostName}` : ""}</p>
          <h1>{e.name}</h1>
          <div className="pe-chips">
            <span>{I.when}{e.startsAt ? `${on(e.startsAt, { weekday: "short", day: "numeric", month: "long", year: "numeric" })} · ${clock(e.startsAt)}` : "Date to be announced"}</span>
            {e.venue && <span>{I.where}{e.venue}</span>}
            {e.onlineUrl && <span>{I.online}{e.venue ? "Also online" : "Online"}</span>}
            <span className="pe-price">{I.ticket}{price ?? "Free"}</span>
          </div>
          <div className="pe-hero-foot">
            {e.status === "cancelled" ? <span className="pe-flag bad">This event has been cancelled</span>
              : over ? <span className="pe-flag">This event has taken place</span>
              : e.status === "closed" ? <span className="pe-flag">Registration has closed</span>
              : <>
                {!done && <a className="pe-cta" href="#register">{cta}</a>}
                {countdown && <span className="pe-flag">{countdown}</span>}
                {left != null && left > 0 && left <= 25 && <span className="pe-flag warn">Only {left} {left === 1 ? "place" : "places"} left</span>}
                {full && <span className="pe-flag warn">Every place is taken</span>}
              </>}
          </div>
        </div>
      </section>

      <div className="pe-body">
        <main className="pe-main">
          {e.description && (
            <section className="pe-card">
              <h2>About this event</h2>
              {e.description.split(/\n{2,}/).map((para, i) => <p key={i}>{para}</p>)}
            </section>
          )}

          {sessions.length > 0 && (
            <section className="pe-card">
              <h2>Agenda</h2>
              <div className="pe-agenda">
                {sessions.map((x) => (
                  <div key={x.id}>
                    <time>{x.startsAt ? clock(x.startsAt) : ""}</time>
                    <span className="pe-dot" aria-hidden />
                    <div>
                      <b>{x.title}</b>
                      {x.abstract && <p>{x.abstract}</p>}
                      <span className="small muted">{[speakers.filter((p) => p.sessionId === x.id).map((p) => `${p.c.firstName} ${p.c.lastName ?? ""}`.trim()).join(", "), x.room, x.track].filter(Boolean).join(" · ")}</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {people.length > 0 && (
            <section className="pe-card">
              <h2>Speakers</h2>
              <div className="pe-people">
                {people.map((c) => <div key={c.id}><span className="avatar">{initials(`${c.firstName} ${c.lastName ?? ""}`.trim())}</span><span><b>{c.firstName} {c.lastName ?? ""}</b><small>{c.title ?? ""}</small></span></div>)}
              </div>
            </section>
          )}

          <section className="pe-card">
            <h2>Good to know</h2>
            <dl className="pe-facts">
              <div><dt>{I.when} When</dt><dd>{e.startsAt ? <>{on(e.startsAt, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}<small>{clock(e.startsAt)}{e.endsAt ? ` to ${clock(e.endsAt)}` : ""} · {e.timezone.replace(/_/g, " ")} time</small></> : "To be announced"}</dd></div>
              {e.venue && <div><dt>{I.where} Where</dt><dd>{e.venue}{e.locationUrl ? <small><a href={e.locationUrl} target="_blank" rel="noopener noreferrer">Open the map</a></small> : null}</dd></div>}
              {e.onlineUrl && <div><dt>{I.online} Online</dt><dd>You can join online<small>The link is on your pass once you have a place</small></dd></div>}
              <div><dt>{I.ticket} Price</dt><dd>{price ?? "Free"}<small>{price ? "The organisers will tell you how to pay once your place is confirmed" : "Registration is needed so we know who to expect"}</small></dd></div>
            </dl>
            {e.startsAt && e.status !== "cancelled" && !over && <p><a className="button" href={`/e/${e.slug}/calendar.ics`}>Add to your calendar</a></p>}
          </section>

          <section className="pe-card pe-share">
            <h2>Share this event</h2>
            <CopyLink url={url} />
            <div className="pe-share-row">
              <a href={`https://www.linkedin.com/sharing/share-offsite/?url=${share}`} target="_blank" rel="noopener noreferrer">LinkedIn</a>
              <a href={`https://twitter.com/intent/tweet?text=${words}&url=${share}`} target="_blank" rel="noopener noreferrer">X</a>
              <a href={`https://wa.me/?text=${words}%20${share}`} target="_blank" rel="noopener noreferrer">WhatsApp</a>
              <a href={`mailto:?subject=${words}&body=${share}`}>Email</a>
            </div>
          </section>
        </main>

        <aside className="pe-side" id="register">
          <div className="pe-box">
            <header>
              <b>{heading}</b>
              <span>{price ?? "Free"}</span>
            </header>
            {filled != null && open && !done && (
              <div className="pe-fill"><i><em style={{ width: `${filled}%` }} /></i><span>{full ? "Every place is taken" : `${taken.n} registered · ${left} ${left === 1 ? "place" : "places"} left`}</span></div>
            )}
            <div className="pe-box-in">
              {e.status === "cancelled" ? (
                <div className="notice" style={{ margin: 0 }}>This event has been cancelled.</div>
              ) : done ? (
                <>
                  <div className="pe-done"><span aria-hidden>✓</span><b>{done === "wait" ? "You're on the waitlist" : done === "pending" ? "Request received" : done === "already" ? "You're already registered" : "You're registered"}</b></div>
                  <p className="muted">{done === "already" ? "Open your events to see your pass." : done === "wait" ? "We will email you the moment a place opens." : done === "pending" ? "The organisers approve each guest. We will email you as soon as they have decided." : emailIsSetUp() ? "Your pass, with its QR code, is on its way by email." : "Open your events below to see your pass."}</p>
                  <div className="actions">
                    {done === "1" && e.startsAt && <a className="button" href={`/e/${e.slug}/calendar.ics`}>Add to your calendar</a>}
                    <Link className="button primary" href="/my">See your events and passes</Link>
                  </div>
                </>
              ) : over ? (
                <div className="notice quiet" style={{ margin: 0 }}>This event has already taken place, so registration is closed. Thank you for your interest.</div>
              ) : e.status === "closed" ? (
                <div className="notice quiet" style={{ margin: 0 }}>Registration for this event has closed.</div>
              ) : (
                <>
                  {notice && <div className="notice">{notice}</div>}
                  {e.requireApproval && <p className="small muted" style={{ marginTop: 0 }}>The organisers approve each guest. You will hear back by email.</p>}
                  {full && !e.requireApproval && <p className="small muted" style={{ marginTop: 0 }}>Join the waitlist and we will email you if a place opens.</p>}
                  <form action={registerGuestAction} className="stack">
                    <input type="hidden" name="eventSlug" value={e.slug} />
                    {ref && /^REG\d{1,12}$/i.test(ref) && <input type="hidden" name="ref" value={ref.toUpperCase()} />}
                    <div className="pe-two">
                      <label>First name<input name="firstName" required autoComplete="given-name" /></label>
                      <label>Last name<input name="lastName" autoComplete="family-name" /></label>
                    </div>
                    <label>Work email<input name="email" type="email" required autoComplete="email" /></label>
                    <label>Mobile (optional)<input name="phone" placeholder="+919876543210" autoComplete="tel" /></label>
                    <FieldInputs fields={fields} />
                    <label className="check"><input type="checkbox" name="whatsappOptIn" /> Send me event updates on WhatsApp</label>
                    <input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" style={{ position: "absolute", left: "-9999px" }} />
                    <button type="submit" className="primary pe-submit">{cta}</button>
                    <p className="small faint" style={{ margin: 0 }}>No account needed. {emailIsSetUp() ? "Your pass arrives by email in a moment. " : ""}We use these details to run this event and to send you updates about it; every email has an unsubscribe link.</p>
                  </form>
                </>
              )}
            </div>
          </div>
          {e.hostName && (
            <div className="pe-host"><span className="avatar">{initials(e.hostName)}</span><span><small>Hosted by</small><b>{e.hostName}</b></span></div>
          )}
          <p className="small pe-links">
            <Link href="/my">Already registered? See your pass</Link>
            {open && agentsEnabled() && <Link href={`/e/${e.slug}/ask`}>Ask a question about this event</Link>}
          </p>
        </aside>
      </div>
    </div>
  );
}
