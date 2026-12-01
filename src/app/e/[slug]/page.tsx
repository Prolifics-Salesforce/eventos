import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { and, asc, count, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { contact, event, eventSession, formField, registration, sessionSpeaker } from "@/db/schema";
import { agentsEnabled } from "@/agents/model";
import { Brand } from "@/components/brand";
import { CopyLink } from "@/components/copy-link";
import { Countdown } from "@/components/countdown";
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
  seats: ico("M6.500 9a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM13.500 9a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM2 16c.4-2.600 2.100-4 4.500-4s4.100 1.400 4.500 4M11.500 12.300c.6-.2 1.300-.3 2-.3 2.400 0 4.100 1.400 4.500 4"),
  check: ico("m5 10.500 3.500 3.500L15.500 6"),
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
 * An event's own page, open to anyone with the link, and the first thing most guests ever see of it.
 * The whole first screen is the invitation: what, when, where, a clock counting down, and the form to register.
 * No sign-in. Registering sends the pass by email.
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
  const cancelled = e.status === "cancelled";
  const open = e.status === "live" && !over;
  const upcoming = open && e.startsAt != null && e.startsAt.getTime() > Date.now();
  const price = e.ticketPrice && e.ticketPrice > 0 ? money(e.ticketPrice, e.currency) : null;
  const cta = e.requireApproval ? "Ask to join" : full ? "Join the waitlist" : price ? "Reserve my place" : "Register now";
  const url = `${appUrl()}/e/${e.slug}`;
  const share = encodeURIComponent(url), words = encodeURIComponent(`${e.name}${e.startsAt ? `, ${on(e.startsAt, { day: "numeric", month: "long" })}` : ""}`);
  const heading = cancelled ? "Cancelled" : done ? "You're in" : over ? "This event has ended" : e.status === "closed" ? "Registration closed" : e.requireApproval ? "Ask for a place" : full ? "Join the waitlist" : "Save your place";
  const paragraphs = (e.description ?? "").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const state = cancelled ? "Cancelled" : over ? "This event has taken place" : e.status === "closed" ? "Registration has closed" : open && !upcoming ? "Happening now" : null;

  return (
    <div className="hue pv" style={hueStyle(e.id)}>
      <section className={`pv-hero ${open ? "" : "quiet"}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="pv-bg" src={e.coverImageUrl ?? defaultBanner(e.id)} alt="" referrerPolicy="no-referrer" />
        <div className="pv-veil" aria-hidden />
        <div className="pv-glow one" aria-hidden /><div className="pv-glow two" aria-hidden />

        <header className="pv-top">
          <Brand size="sm" />
          <ThemeToggle />
        </header>

        <div className="pv-grid">
          <div className="pv-pitch">
            <p className="pv-kicker"><span>{kind}</span>{e.hostName ? <em>hosted by {e.hostName}</em> : null}</p>
            <h1>{e.name}</h1>
            <div className="pv-when">
              {e.startsAt
                ? <span className="pv-cal"><small>{on(e.startsAt, { month: "short" })}</small><b>{on(e.startsAt, { day: "numeric" })}</b></span>
                : <span className="pv-cal"><small>Soon</small><b>?</b></span>}
              <span className="pv-lines">
                <b>{e.startsAt ? on(e.startsAt, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : "Date to be announced"}</b>
                <span>{[e.startsAt ? `${clock(e.startsAt)}${e.endsAt ? ` to ${clock(e.endsAt)}` : ""}` : null, e.venue, e.onlineUrl ? (e.venue ? "also online" : "online") : null].filter(Boolean).join("  ·  ")}</span>
              </span>
            </div>
            {upcoming && !done ? <Countdown to={e.startsAt!.toISOString()} /> : state ? <p className={`pv-state ${cancelled ? "bad" : ""}`}>{state}</p> : null}
            {paragraphs[0] && <p className="pv-lede">{paragraphs[0].length > 240 ? `${paragraphs[0].slice(0, 237)}…` : paragraphs[0]}</p>}
            <div className="pv-tags">
              <span className="strong">{I.ticket}{price ?? "Free to attend"}</span>
              {open && left != null && !full && <span className={left <= 25 ? "warn" : ""}>{I.seats}{left <= 25 ? `Only ${left} ${left === 1 ? "place" : "places"} left` : `${left} places left`}</span>}
              {open && full && <span className="warn">{I.seats}Every place is taken</span>}
              {open && taken.n >= 5 && <span>{I.check}{taken.n} people are going</span>}
            </div>
          </div>

          <aside className="pv-ticket" id="register">
            <header>
              <b>{heading}</b>
              <span>{price ?? "Free"}</span>
            </header>
            {filled != null && open && !done && <div className="pv-fill"><i><em style={{ width: `${filled}%` }} /></i><span>{full ? "Every place is taken" : `${taken.n} registered · ${left} ${left === 1 ? "place" : "places"} left`}</span></div>}
            <div className="pv-ticket-in">
              {cancelled ? (
                <p className="pv-msg">This event has been cancelled. We are sorry for the change of plan.</p>
              ) : done ? (
                <>
                  <div className="pv-done"><span aria-hidden>{I.check}</span><b>{done === "wait" ? "You're on the waitlist" : done === "pending" ? "Request received" : done === "already" ? "You're already registered" : "You're registered"}</b></div>
                  <p className="pv-msg">{done === "already" ? "Open your events to see your pass." : done === "wait" ? "We will email you the moment a place opens." : done === "pending" ? "The organisers approve each guest. We will email you as soon as they have decided." : emailIsSetUp() ? "Your pass, with its QR code, is on its way by email." : "Open your events below to see your pass."}</p>
                  <div className="actions">
                    {done === "1" && e.startsAt && <a className="button" href={`/e/${e.slug}/calendar.ics`}>Add to your calendar</a>}
                    <Link className="button primary" href="/my">See your pass</Link>
                  </div>
                </>
              ) : over ? (
                <p className="pv-msg">This event has already taken place, so registration is closed. Thank you for your interest.</p>
              ) : e.status === "closed" ? (
                <p className="pv-msg">Registration for this event has closed.</p>
              ) : (
                <>
                  {notice && <div className="notice">{notice}</div>}
                  {e.requireApproval && <p className="small muted" style={{ marginTop: 0 }}>The organisers approve each guest. You will hear back by email.</p>}
                  {full && !e.requireApproval && <p className="small muted" style={{ marginTop: 0 }}>Join the waitlist and we will email you if a place opens.</p>}
                  <form action={registerGuestAction} className="stack">
                    <input type="hidden" name="eventSlug" value={e.slug} />
                    {ref && /^REG\d{1,12}$/i.test(ref) && <input type="hidden" name="ref" value={ref.toUpperCase()} />}
                    <div className="pv-two">
                      <label>First name<input name="firstName" required autoComplete="given-name" /></label>
                      <label>Last name<input name="lastName" autoComplete="family-name" /></label>
                    </div>
                    <label>Work email<input name="email" type="email" required autoComplete="email" /></label>
                    <label>Mobile (optional)<input name="phone" placeholder="+919876543210" autoComplete="tel" /></label>
                    <FieldInputs fields={fields} />
                    <label className="check"><input type="checkbox" name="whatsappOptIn" /> Send me event updates on WhatsApp</label>
                    <input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" style={{ position: "absolute", left: "-9999px" }} />
                    <button type="submit" className="primary pv-submit">{cta}</button>
                    <p className="pv-fine">No account needed.{emailIsSetUp() ? " Your pass arrives by email in a moment." : ""} We use these details only to run this event; every email has an unsubscribe link.</p>
                  </form>
                </>
              )}
            </div>
            <footer>
              <Link href="/my">Already registered? See your pass</Link>
              {open && agentsEnabled() && <Link href={`/e/${e.slug}/ask`}>Ask a question</Link>}
            </footer>
          </aside>
        </div>
        {(paragraphs.length > 0 || sessions.length > 0) && <a className="pv-more" href="#about">What to expect <span aria-hidden>↓</span></a>}
      </section>

      <div className="pv-body" id="about">
        <div className="pv-glance">
          <div><span>{I.when}</span><small>When</small><b>{e.startsAt ? on(e.startsAt, { day: "numeric", month: "long", year: "numeric" }) : "To be announced"}</b><em>{e.startsAt ? `${clock(e.startsAt)}${e.endsAt ? ` to ${clock(e.endsAt)}` : ""}, ${e.timezone.replace(/_/g, " ")} time` : ""}</em></div>
          <div><span>{e.venue ? I.where : I.online}</span><small>Where</small><b>{e.venue ?? (e.onlineUrl ? "Online" : "To be announced")}</b><em>{e.locationUrl ? <a href={e.locationUrl} target="_blank" rel="noopener noreferrer">Open the map</a> : e.onlineUrl ? "The link is on your pass" : ""}</em></div>
          <div><span>{I.ticket}</span><small>Price</small><b>{price ?? "Free"}</b><em>{price ? "How to pay comes with your confirmation" : "Just register so we expect you"}</em></div>
          {e.hostName && <div><span className="pv-hostface">{initials(e.hostName)}</span><small>Hosted by</small><b>{e.hostName}</b><em>&nbsp;</em></div>}
        </div>

        {paragraphs.length > 0 && (
          <section className="pv-sec">
            <h2><span>01</span>About this event</h2>
            <div className="pv-about">{paragraphs.map((para, i) => <p key={i}>{para}</p>)}</div>
          </section>
        )}

        {sessions.length > 0 && (
          <section className="pv-sec">
            <h2><span>{paragraphs.length ? "02" : "01"}</span>The agenda</h2>
            <div className="pv-agenda">
              {sessions.map((x) => (
                <article key={x.id}>
                  <time>{x.startsAt ? clock(x.startsAt) : ""}{x.endsAt && x.startsAt ? <small>{Math.round((x.endsAt.getTime() - x.startsAt.getTime()) / 60_000)} min</small> : null}</time>
                  <div>
                    <b>{x.title}</b>
                    {x.abstract && <p>{x.abstract}</p>}
                    <span>{speakers.filter((p) => p.sessionId === x.id).map((p) => <em key={p.c.id}>{`${p.c.firstName} ${p.c.lastName ?? ""}`.trim()}</em>)}{x.room ? <i>{x.room}</i> : null}{x.track ? <i>{x.track}</i> : null}</span>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {people.length > 0 && (
          <section className="pv-sec">
            <h2><span>{String(1 + (paragraphs.length ? 1 : 0) + (sessions.length ? 1 : 0)).padStart(2, "0")}</span>Who you will hear from</h2>
            <div className="pv-people">
              {people.map((c) => <div key={c.id}><span className="avatar">{initials(`${c.firstName} ${c.lastName ?? ""}`.trim())}</span><b>{c.firstName} {c.lastName ?? ""}</b><small>{c.title ?? ""}</small></div>)}
            </div>
          </section>
        )}

        <section className="pv-band">
          <div>
            <h2>{open ? (done ? "See you there" : "Ready to join us?") : "Share this event"}</h2>
            <p>{open && !done ? `${price ? "Reserve" : "Register"} in under a minute. Your pass comes by email.` : "Know someone who should see this? Send them the link."}</p>
          </div>
          <div className="pv-band-acts">
            {open && !done && <a className="pv-cta" href="#register">{cta}</a>}
            {e.startsAt && !cancelled && !over && <a className="pv-ghost" href={`/e/${e.slug}/calendar.ics`}>Add to calendar</a>}
          </div>
          <div className="pv-share">
            <CopyLink url={url} />
            <span>
              <a href={`https://www.linkedin.com/sharing/share-offsite/?url=${share}`} target="_blank" rel="noopener noreferrer">LinkedIn</a>
              <a href={`https://twitter.com/intent/tweet?text=${words}&url=${share}`} target="_blank" rel="noopener noreferrer">X</a>
              <a href={`https://wa.me/?text=${words}%20${share}`} target="_blank" rel="noopener noreferrer">WhatsApp</a>
              <a href={`mailto:?subject=${words}&body=${share}`}>Email</a>
            </span>
          </div>
        </section>
      </div>

      {open && !done && <a className="pv-sticky" href="#register"><span><b>{e.name}</b><small>{price ?? "Free"}{left != null && !full ? ` · ${left} places left` : ""}</small></span><em>{cta}</em></a>}
    </div>
  );
}
