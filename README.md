# Prolifics Events

The Prolifics event platform for B2B booths, field marketing and conferences, AI-native.
One instance serves one organisation, on one data model.

## Run it

```
npm install
cp .env.example .env
npm run db:seed     # creates roles, an admin, three agents; prints an API key once
npm run dev         # http://localhost:3000 lists the registered tools
npm test            # the Phase 0 exit gate, against an embedded Postgres
```

With no `DATABASE_URL`, data lives in an embedded Postgres under `./.data`.
For a real instance, `docker compose up -d db` and set `DATABASE_URL`.

Call tools:

```
curl -X POST localhost:3000/api/tools/event.create \
  -H "authorization: Bearer $KEY" -H "content-type: application/json" \
  -d '{"name":"Partner Summit","kind":"conference"}'
```

## How it is built

| Path | What it is |
| --- | --- |
| `src/db/schema.ts` | The single data model. `sys_*` tables are the platform; the rest are business records sharing the same system fields |
| `src/platform/tools.ts` | The tool registry. `invoke()` is the only way to change data: validation, permission, autonomy dial, transaction, events, audit |
| `src/platform/events.ts` | Domain events, written with the change that caused them, delivered at least once |
| `src/platform/outbox.ts` | Everything leaving the instance (email, WhatsApp, webhooks): queued, retried, reclaimed after a crash |
| `src/platform/permissions.ts` | The permission catalogue and default roles, for people and agents alike |
| `src/tools/` | The tools themselves. Add a file, import it in `index.ts` |
| `tests/gate.test.ts` | Proves the same call by a person and an agent is permissioned and audited |

## Rules of the house

1. Nothing writes to the database except a tool handler.
2. A tool declares one permission and one risk. Agents are held for approval on `external` and `destructive` tools unless a `sys_policy` row says otherwise.
3. Handlers emit events and enqueue messages through `ctx`, never directly, so they commit or roll back with the change.
4. A schema change is a new migration: edit `schema.ts`, run `npm run db:generate`, commit the SQL.

## What works today

- **Events:** booth, field and conference events; draft, live, closed, archived, cancelled; edit every detail after creation; copy an event's setup to start the next one; cancel with a notice to every guest.
- **Guest lists:** paste a list, send invitations with a personal reply link, public registration at `/e/<slug>` with a description, picture, map link, your own questions and the agenda, places and an automatic waitlist, and, if you choose, approval of each guest before they get a place.
- **A guest's own account:** at `/my`, a guest enters their email, gets a link, and sees every event they are registered for with the pass and QR code for each. No password.
- **The guest's page:** one link that is the invitation reply, the pass with QR, the waitlist notice, a way to cancel, and the post-event question.
- **On the day:** phone-first door desk with pass scanning, walk-ins and undo, booth lead capture, check-in with PIN, printable badges.
- **Conferences:** sessions and speakers, shown on the public page.
- **Messaging:** messages to a segment of guests, now or at a set time; a confirmation on registration with your own note; reminders a day and an hour before; a feedback request afterwards. Every email carries an unsubscribe link and goes out as text and HTML. Email goes out over SMTP once `SMTP_URL` is set.
- **Insights:** per event and across the programme: the funnel from list to lead, budget planned and actual, cost per attendee and per lead, pipeline entered by sales, return, and guest score.
- **Agents:** Builder, Lead Intelligence, Analyst and Outreach run through the same tools as people; the Concierge answers guests on the public page. Outward-facing actions wait in the Inbox, where you can reword a draft before approving it. The Agents screen sets what each may do alone. A playbook in Settings gives every agent your organisation's rules.
- **Banners:** each event shows a standard Prolifics picture with its name and date set on it, or a banner the organiser uploads when creating the event or in its Setup tab. Uploaded banners are kept in the database and served at `/banners/<event id>`.
- **Prolifics website (HubSpot):** live and closed events are written to the HubDB table "Happenings" and the table is published; rows added or changed in HubSpot become or update events (on the events list at most once a minute, with "Sync with HubSpot", and by the cron). An event whose row is removed in HubSpot is unlisted, never deleted. Settings shows the table's columns and the last failure.
- **Outside events and team rooms:** an organiser or admin can add an event someone else is putting on (a ministry, an industry body, a partner) and send people to it, or send a team to one of our own events. Anyone but a viewer can be sent; each person is emailed a link. The event's room, open only to the team and to those who manage teams, holds the plan door to door, the ground rules, the team budget with every expense (people add their own; admins see all), the people the team met (logged as leads, so scoring, follow-up and Insights work as at our own events), a group chat, and voice and video calls. Team expenses count in the event's cost everywhere in Insights. Outside events never get a registration page and never go to the website. Expenses are claims: each carries its bill (a PDF or a photo, kept in the database and served at `/receipts/<id>` to the team only) and waits until someone who manages teams approves it or turns it down with a reason; turned-down claims are not counted as spent. In the chat a call is one card (who started it, who joined, how long), and a lead captured at the event is announced there. The side menu can be hidden and shown from the top bar.
- **Scout (research agent):** every morning at 6:00 India time, and when an admin presses Search now, the Scout searches the web through Claude for upcoming events in India worth attending and records each with every source it read (official page, news, social posts, listings) and a quote from each. Only admins see the finds; "Add this event" turns one into an outside event with a room. What it looks for, and where, is set on the Scout screen.
- **Guardrails:** nobody but an admin decides their own expense claim; a salesperson changes only their own leads; a to-do is closed by its owner, its author or an organiser; the door cannot admit someone pending, declined or cancelled; cancelled and archived events take no new guests; an event with claims cannot be deleted; outside events take no registrations and show nothing in public. Agents work inside limits enforced in code and listed on the Agents screen: daily run ceilings (`AGENT_RUNS_PER_DAY`, default 200), messages that link only to this site, a Concierge pinned to its own event, and approval by a person for anything outward-facing. Approvals (formerly Inbox) holds agent actions and expense claims waiting for a decision. The HubSpot sync has its own view under Activity, with the only "Sync now" button.
- **Leads, end to end:** every lead has one owner and a stage (new, contacted, meeting booked, proposal sent, won, lost). Its page at `/leads/<id>` shows the whole journey on one timeline: the first conversation, the agent's score, messages sent, follow-ups, stage moves, notes and handovers. Only the owner or an organiser moves it along; an organiser hands it to someone else. Insights is built around this: a pipeline board, how far leads get, who is bringing them in, what needs attention, and the cost and return of each event.
- **Each event's public page:** `/e/<slug>` needs no sign-in, carries the event's banner, agenda, speakers, price and a registration form, and gives a rich preview (name, date, banner) when the link is pasted into a post or a message. Registration closes by itself once the event is over. The console's event page shows the link with a copy button. Outside events have no public page, guest list, agenda, messages or door desk.
- **Several accounts at once:** each browser tab can be signed in as a different team member. My account offers "Sign in as someone else in a new tab", which opens `/t/<n>/signin`; signing in or out there leaves the other tabs alone.
- **Team:** people with roles, password change, reset by an administrator or by an emailed link. Each role sees only its own screens. Activity is the full ledger.
- **Privacy:** an administrator can download or erase everything held about one person (Settings).
- **Other systems:** signed webhooks to a CRM or warehouse (Settings), and `/api/mcp` for other assistants.

On a Mac, double-click `start.command` to install, set up and start everything.

## Documentation

- `docs/TOOLS.md`: every tool, the permission it needs and whether an agent needs approval for it. Generated from the code.
- `docs/DATA-MODEL.md`: every table and column. Generated from the code.
- `docs/ROUTES.md`: every screen and endpoint and who can open it. Generated from the code.
- `docs/KNOWN-GAPS.md`: what this build does not do. Read it before using real data.

## Sample data

`npm run db:demo` (or double-click `load-sample-data.command` on a Mac) fills an empty instance with three
events, guests, sessions, leads, an agent run and approvals waiting in the Inbox. Stop the server first.
It does nothing if the instance already has events.

## Design

One stylesheet, `src/app/globals.css`, holds the whole design system. The Prolifics wordmark and the standard event pictures are in `public/brand/`; the mark is drawn by `src/components/brand.tsx`. The palette is Prolifics: navy `#24275f`, blue `#1385bc` and cyan `#1097cb`, with the
navy-blue-teal-green-orange line from the Prolifics banners. Within it, colour still says who is acting:
blue for people, mint for agents, amber for anything waiting on a person's decision, rose for refusals.
Type is Bricolage Grotesque for headings and Instrument Sans for text, both bundled, so nothing loads
from an outside font service. Light and dark follow the device, or the switch in the top bar. The sign-in,
password reset and guest sign-in screens share one frame (`src/components/auth-shell.tsx`) and are always light.

## Settings (`.env`)

| Setting | What it does |
| --- | --- |
| `ANTHROPIC_API_KEY` | Switches the agents and the Scout on. Without it everything else still works |
| `SCOUT_MODEL` | The model the Scout searches with. Default `claude-opus-5-5` |
| `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL` | A TURN relay for team-room calls, for networks that block direct connections. Without it, calls use public STUN, which works on most networks |
| `SMTP_URL`, `MAIL_FROM` | Sends real email. Without them, emails print in the server log |
| `APP_URL` | The public address, used in links inside emails |
| `ORG_NAME`, `BRAND_COLOR` | The name and colour at the top of every email |
| `APP_TIMEZONE`, `APP_CURRENCY` | What new events start with. Default `Asia/Kolkata` and `INR`; each event can be changed in its Setup tab |
| `HUBSPOT_SERVICE_KEY` | Keeps events in step with the HubSpot HubDB table the Prolifics website reads (server-side only). Without it, no sync runs |
| `HUBSPOT_TABLE_ID` | The HubDB table. Default `608654438` ("Happenings") |
| `DATABASE_URL` | A real Postgres. Without it, an embedded database in `./.data` is used |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The first administrator, created by `npm run db:seed` |

## Running it for real

`docker-compose.yml` runs the app with Postgres. Set `POSTGRES_PASSWORD`, `APP_URL` and the admin
settings in `.env`, run `docker compose up -d --build`, then `docker compose exec app npm run db:seed`.
Put a reverse proxy with HTTPS in front of port 3000 and back up the `dbdata` volume.

### Branches

There are two: `dev` and `main`. All work is pushed to `dev` first. The live site follows `main` and nothing else, so a change goes live only when `dev` is merged into `main`:

```
git checkout main && git merge --ff-only dev && git push origin main && git checkout dev
```

Vercel does not build `dev` (`vercel.json`): the hosting settings exist for production only, so a preview would have no database. Test `dev` on your own machine.

### On Vercel

A serverless host has no long-running process, so three things work differently there:

- The build (`vercel-build`) applies migrations and creates the roles and service accounts. Web processes do neither.
- The background work (events, email, reminders, agent runs) is one pass of `/api/cron/tick`, called every minute by the
  cron in `vercel.json`. Set `CRON_SECRET`; the route refuses calls without it. Per-minute cron needs a paid Vercel plan.
- Set `DATABASE_URL` to a hosted Postgres, using its pooled address, and keep the function region next to the database.

Email and agent work therefore start within about a minute of being queued, not within seconds.

## Not here yet

WhatsApp delivery, a native Salesforce or HubSpot sync (webhooks are the bridge for now), single sign-on,
an attendee mobile app, attendee networking, sponsor and exhibitor management, ticketing and payments,
virtual and hybrid sessions, a page and email designer, QR scanning at the desk, memory across events,
a light theme, and a separate worker process for a multi-server install: outside Vercel the background
worker runs inside the web process, which is right for one server only.
