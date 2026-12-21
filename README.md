# intalent Joining Assurance

*Every offer deserves a successful Day 1.*

An AI-powered companion that keeps candidates engaged between offer acceptance and Day 1, confirms their joining plans, and alerts recruiters when someone needs help. It's built so it can ship as a module inside the intalent Agentic Hiring OS, as a standalone product connected to any ATS or HRIS through its API and webhooks, or as a self-serve web app for product-led growth.

This repository implements the **MVP** from the product brief (§13):

| MVP capability | Where |
|---|---|
| Offer-to-join candidate tracking | Candidates list and detail pages, CSV import, `POST /api/v1/candidates` |
| Automated WhatsApp/email engagement | `src/lib/channels` (Meta WhatsApp Cloud API, Twilio WhatsApp/SMS, Resend email), `src/lib/engine/dispatcher.ts` |
| Configurable follow-up schedules | Engagement Journeys (editable steps); adapts to the notice period (`src/lib/engine/schedule.ts`) |
| Two-way candidate conversations | Inbound webhooks plus the candidate joining page `/j/:token`; recruiters can reply from the candidate page |
| Joining-date confirmation | Commitment pulse checks with quick replies, Day-1 arrival check, commitment timeline |
| Candidate concerns detection | `src/lib/ai`: Claude (structured output), with a deterministic rules engine as fallback |
| Recruiter alerts & escalation | Concerns with owner and suggested action, the Attention Required queue, outbound webhooks |
| Joining calendar | `/calendar` |
| Basic joining analytics | `/analytics`: conversion, readiness, dropout reasons, and breakdowns by recruiter, department, location and source |

**Phase 2** (brief §13) adds:

| Capability | Where |
|---|---|
| AI knowledge-based Q&A | Answers from approved answers (now categorised) **and** the candidate's own confirmed details (first day, document status). Unanswered questions become "answer and teach" alerts: the recruiter's reply goes to the candidate and can be saved as an approved answer. |
| Personalized candidate portal | `/j/:token`: journey, things to complete (secure uploads), first-day details, "Meet your team", AI companion chat, opt-in to check-in calls |
| Documentation tracking | Settings → Documentation checklist (template) → per-candidate checklist; uploads to private R2 storage; verify / request re-upload / not required; readiness signal; reminders that list only what's outstanding |
| Hiring manager engagement | Managers get an email link (no login) to record a video or voice note or write a welcome; it's delivered on the journey's welcome step, never invented; one automatic reminder |
| AI voice check-ins | Consented calls via Twilio Voice (`src/lib/engine/voice.ts`): AI disclosure, decline / call later / ask for a person, same interpreter as messages, summary in the brief's format. Without Twilio, recruiters can run the identical flow in a simulator. |
| HRMS/HCM integrations | Vendor-neutral onboarding handoff: `candidate.ready_for_onboarding` webhook and `GET /api/v1/candidates/:id/onboarding` with signed, expiring document links; `PATCH` accepts checklist updates (e.g. from a background-check vendor). |
| Multilingual | Candidate language setting; with Claude, replies and journey messages are in the candidate's language. |

### Product guardrails (from the brief)
- The AI never negotiates pay, approves date changes, makes commitments or pressures candidates. It acknowledges the request and escalates it, and the recruiter approves. Every reply also passes an output check (`src/lib/ai/guard.ts`) that holds back a draft which does any of these and escalates instead.
- A Day-1 "I've arrived" reply is raised for one-tap recruiter confirmation rather than marking the candidate joined automatically.
- Answers come only from **employer-approved knowledge** (Settings → Approved answers). Unknown questions are escalated.
- Readiness is **explainable and rules-based** (On track / Needs attention / Intervention required), and every status is shown with the indicators behind it. Silence alone never raises "Intervention required".
- Frequency is personalised: optional touchpoints are skipped for candidates who are clearly on track, and pulse checks aren't repeated right after a confirmation.
- Quiet hours, opt-out (`STOP`), AI disclosure, an "always reach a person" option, and a no-documents-in-chat rule.
- Engagement stops immediately when a candidate joins, drops out or has their offer rescinded. Changing the joining date rebuilds the schedule.

## Quick start

```bash
npm install
cp .dev.vars.example .dev.vars   # local secrets; defaults work for development
npm run setup                    # create the local D1 database and load the demo workspace
npm run dev                      # http://localhost:3000
```

Sign in with **demo@acme.test / demo1234**, or create a new workspace at `/signup`.

Without channel credentials, outbound messages are recorded as **simulated**, so the whole product can be tried end to end:
- On a candidate page, use **"Test: reply as …"** to play the candidate and watch the companion respond, flag concerns and update readiness.
- Use **Open candidate view** to see the candidate's mobile joining page and chat as them.
- **Run scheduler now** (top bar) processes any engagements that are due.

`npm run preview` builds the app and runs it on Cloudflare's local Workers runtime (`http://localhost:8787`), which is closer to production than `npm run dev`.

## Configuration

The app runs on **Cloudflare Workers** with a **D1** (SQLite) database bound as `DB` and a private **R2** bucket bound as `FILES` for candidate documents and welcome recordings (see `wrangler.jsonc`). Set values locally in `.dev.vars`; in production use `npx wrangler secret put NAME` or the Cloudflare dashboard (Worker → Settings → Variables and Secrets). No redeploy is needed after changing a secret.

| Name | Purpose |
|---|---|
| `AUTH_SECRET` | Session signing secret (32+ characters). **Required.** |
| `APP_URL` | Public base URL, used for candidate links and Twilio signature validation. **Required.** |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Turns on the Claude-powered companion (default model `claude-opus-5-5`, low effort, server-side refusal fallback). Without a key, the rules engine is used. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Outbound email via [Resend](https://resend.com). `EMAIL_FROM` must use a domain verified in Resend. |
| `INBOUND_EMAIL_SECRET` | Shared secret for the inbound email webhook. Send it in the `x-inbound-secret` header, as `Authorization: Bearer …`, or as the password of HTTP Basic auth (for providers that only take credentials in the webhook URL). |
| `WHATSAPP_CLOUD_TOKEN`, `WHATSAPP_CLOUD_PHONE_ID`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` | Meta WhatsApp Cloud API. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM`, `TWILIO_SMS_FROM` | Twilio WhatsApp / SMS. |
| `TWILIO_VOICE_FROM` | Twilio number for AI voice check-in calls (with `TWILIO_ACCOUNT_SID`/`TWILIO_AUTH_TOKEN`). Without it, calls run in the in-app simulator. |
| `CRON_SECRET` | Optional. Only needed to call `/api/cron/tick` from outside; Cron Triggers call it in-process. |

**Inbound webhooks:** `/api/webhooks/whatsapp` (Meta), `/api/webhooks/twilio` (WhatsApp and SMS), `/api/webhooks/email` (Resend, SendGrid, Postmark or Mailgun inbound; JSON or form data). Each one is verified and is rejected when its secret isn't configured: `WHATSAPP_APP_SECRET` and `WHATSAPP_VERIFY_TOKEN` (Meta), `TWILIO_AUTH_TOKEN` (Twilio, including voice callbacks), `INBOUND_EMAIL_SECRET` (email).

**Your numbers and addresses:** under Settings → Your numbers and addresses, admins register the WhatsApp/SMS numbers (or Meta phone number ID) and email addresses or `@domains` that candidates write to. A message to a registered number is matched only against that workspace's candidates. A message that could belong to more than one candidate, or to candidates in more than one workspace, is not attached: it is held under "Messages to review" (or, when the workspace can't be determined, logged for the operator in the `InboundReview` table).

> WhatsApp note: outside Meta's 24-hour service window, business-initiated messages must use pre-approved templates. Register your journey messages as templates before going live.

**Scheduled engagements** run on Cloudflare **Cron Triggers** (`wrangler.jsonc`): every 5 minutes for due messages, plus an hourly readiness sweep. `worker.ts` handles them by calling `/api/cron/tick` inside the Worker.

## Settings and flags

Behaviour changes are controlled by environment settings. Values `1`, `true`, `on` or `yes` turn a flag on.

| Setting | Default | What it does |
|---|---|---|
| `LINK_TOKEN_DAYS_AFTER_JOINING` | `30` | Joining-page and manager-welcome links stop working this many days after the joining date. Recruiters can also switch a link off or issue a new one on the candidate page. |
| `LEGACY_LINK_TOKENS` | off | Temporary: keep accepting links issued before random link tokens (see "Upgrading" below). |
| `LEGACY_OPEN_ADMIN_ACTIONS` | off | Temporary: let any signed-in user manage API keys, webhooks, admins, channel numbers, the HRMS connection and workspace settings. By default only admins can. |
| `INBOUND_EMAIL_ALLOW_URL_SECRET` | off | Temporary: also accept the inbound-email secret as `?secret=` in the URL. |
| `INBOUND_REQUIRE_CHANNEL_MAPPING` | off | Only match inbound messages sent to a number/address registered to a workspace; everything else goes to review. |
| `WEBHOOK_ALLOW_UNVERIFIED` | off | Local testing only: accept channel webhooks whose secret isn't set. Ignored when `NODE_ENV=production`. |
| `AUTO_MARK_JOINED_ON_ARRIVAL` | off | Restore the old Day-1 behaviour. By default, when a reply reads as "I've arrived", the candidate is shown under "Arrivals to confirm" and the recruiter confirms with one tap. |
| `REPLY_GUARD_MODE` | `enforce` | Output check on every companion reply: a draft that negotiates or quotes pay, approves a date change, makes a commitment or pressures the candidate is held back, replaced with a hand-off to the recruiter, and raised as a concern. `log` only records the finding on the message; `off` disables it. Figures that appear in approved answers are allowed. |
| `CONCERN_SLA_HOURS` | `high:4,medium:24,low:72` | Response-time targets for concerns. Overdue concerns are shown on the dashboard, the candidate page and in analytics. |
| `CONCERN_SLA_ESCALATION` | off | Email the assigned recruiter and workspace admins (once) when a concern passes its target, and send `concern.sla_breached`. |
| `HRMS_CONNECTORS_ENABLED` | off | Turn on HRMS connectors. Each workspace must also switch its own connection on. |
| `CONNECTOR_SECRET_KEY` | — | 32+ characters. Encrypts HRMS credentials at rest; required to save them. |
| `MARLEY_ENABLED` | off | Marley, the recruiter assistant: suggestion cards, the Marley page and its nav item. Every `MARLEY_*` piece below also needs this on. |
| `MARLEY_TRUST_DIAL` | off | Offer to do a low-risk kind of step on its own after a run of yeses. Tuning: `MARLEY_TRUST_STREAK` (10, at least 3), `MARLEY_TRUST_WINDOW_DAYS` (30), `MARLEY_TRUST_COOLDOWN_DAYS` (30). |
| `MARLEY_MORNING_DIGEST` | off | Non-urgent cards wait for one morning card per recruiter; urgent ones come at once. |
| `MARLEY_UNDO` | off | Hold window for candidate-facing sends (`MARLEY_HOLD_SECONDS`, default 60, 0 to 900) and "undo that". |
| `MARLEY_RECURRING_ASKS` | off | Notice questions a recruiter asks Marley regularly and offer to have the answer ready on a schedule. |
| `MARLEY_AUTOMATE_MANUAL` | off | Notice a message a recruiter keeps sending by hand at the same journey point and offer to add it to their joiners' journeys. |

### Companion name
Candidates talk to the companion by the workspace's companion name (Settings → Workspace & companion). New workspaces start with **Sanya**; workspaces that already set a name keep it. The database column default was left unchanged to avoid a table rebuild on D1; the app sets the name explicitly.

### Roles
`admin` users manage the workspace: settings, API keys, webhooks, channel numbers, the HRMS connection, unmatched-message review and adding other admins. `recruiter` and `hiring_manager` users work with candidates and get a clear refusal for admin-only actions.

### HRMS connectors
Beyond the generic webhooks and onboarding API, a workspace can connect **BambooHR**, **Keka**, **HiBob**, **Zoho People**, **Personio** or **PeopleStrong** (Settings → HRMS connection) to create the new-joiner record and read back start-date changes:

| HRMS | Creates/updates | Reads start date | Auth |
|---|---|---|---|
| BambooHR | `POST /v1/employees/` (id from `Location`), `POST /v1/employees/{id}/` | `GET /v1/employees/{id}/?fields=hireDate` | API key (Basic) |
| Keka | `POST /api/v1/hire/preboarding/candidates`, `PUT …/{id}` | `GET …/{id}` (`expectedDateOfJoining`) | Client id, secret and API key → token from `login.keka.com/connect/token` (`grant_type=kekaapi`) |
| HiBob | `POST /v1/people`, `PUT /v1/people/{id}` (`work.startDate`) | `POST /v1/people/{id}` with `fields` | Service user id and token (Basic) |
| Zoho People | `POST /people/api/forms/json/{form}/insertRecord` (id `response.result.pkId`), `…/updateRecord` (`Dateofjoining`) | `GET /people/api/forms/{form}/getDataByID?recordId=` | Client id, secret and refresh token (Self Client, scopes `ZOHOPEOPLE.forms.CREATE,UPDATE,READ`) → token from `accounts.zoho.{dc}/oauth/v2/token`; data centre per workspace |
| Personio | `POST /v2/persons` with one employment (status `ONBOARDING`), `PATCH /v2/persons/{id}/employments/{employmentId}` | `GET /v2/persons/{id}/employments` (`employment_start_date`) | Client id and secret → token from `POST /v2/auth/token` (`client_credentials`) |
| PeopleStrong | `POST /api/integrationframework/inbound?integrationName=…` (`Action` Create/Update) | Optional: `POST /api/integrationframework/outbound?flag=3&integrationName=…` (`DateOfJoining`) | Client id and secret (Basic) → 5-minute token from `/client-config/api/kong/generateToken`; `apikey` header |

The record is created when all required documents are verified (or on enrolment, per workspace) and updated when the joining date changes. The hourly sweep reads start dates back: a difference is raised to the recruiter as a joining-date concern by default, or applied directly if the workspace chooses. Assumptions to confirm against a customer tenant before go-live: Keka's token endpoint and the shape of its create/read responses; HiBob's update and read endpoints; BambooHR department/location values must already exist in BambooHR (or switch them off). Connector code is in `src/lib/hrms/`; tests use fake `fetch` implementations.

Each connector sends only the basics: name, email, phone, job title, department, location and joining date (fewer where the HRMS needs its own ids). Nothing about pay or identity documents is sent. To confirm on a real account before go-live:
- **Zoho People:** the `/people/api/…` path prefix (some Zoho samples omit `/people`); the field label names on the customer's form (`FirstName`, `LastName`, `EmailID`, `Mobile`, `Designation`, `Department`, `LocationName`, `Dateofjoining`, `EmployeeID`); whether Designation/Department/Location are lookups that need ids (switch department/location off if so); `EmployeeID` is mandatory unless the organisation auto-numbers (set a prefix, which becomes prefix + the end of our candidate id); the organisation's date format; that `isNonUser=true` adds the profile without inviting the joiner.
- **Personio:** department and office need Personio ids and phone has no v2 person field, so these aren't sent; that status `ONBOARDING` is accepted on create; which employment to use when a person has several (we prefer `ONBOARDING`).
- **PeopleStrong:** the public docs cover only the token and outbound (read) integrations. The inbound path, body shape and integration name come from PeopleStrong's integrations team; field names follow the outbound Employee Master Data (`FirstName`, `LastName`, `PersonalMaildID`, `MobileNumber`, `DesignationName`, `OrgUnit1`, `WorksiteName`, `DateOfJoining`). Also confirm the token field in the token response and the id the inbound response returns (without one, the record is keyed by the joiner's email). Read-back is off unless an outbound integration is named, because reading an outbound integration may move a marker other consumers rely on.

### Engagement before the offer
`POST /api/v1/candidates` accepts an optional `priorEngagement` object from the hiring process:

```json
"priorEngagement": { "replySpeedMedianHours": 2, "missedSteps": 1, "riskLevel": "medium",
                     "reasons": ["Missed one interview slot"], "source": "intalent" }
```

`riskLevel` is required (`low`, `medium`, `high`); up to 5 `reasons` of up to 200 characters each. CSV imports take `prior_risk_level`, `prior_reasons` (separated by `|`), `prior_reply_speed_median_hours`, `prior_missed_steps` and `prior_source`. It appears in the readiness indicators, e.g. "Before the offer: usually replied within 2 hours; missed one interview slot". On its own it can raise readiness to "Needs attention" at most (and only until the candidate confirms after the offer), never "Intervention required". It is not shown to the candidate or given to the AI.

### Marley (recruiter assistant)
Marley is the recruiter-facing side; candidates still only ever hear from the companion (Sanya by default). Behind `MARLEY_ENABLED` (off), the recruiter app gets a **Marley** page with cards sorted by urgency, each with a plain reason built from facts, a ready suggestion and Yes/No. Nothing runs without a yes, except the kinds a recruiter has explicitly switched to automatic.

| Card | What a yes does | Can become automatic? |
|---|---|---|
| Items still open (documents, laptop pickup…) close to joining | The companion sends a reminder listing what's open | Yes (trust dial) |
| No reply to the last two check-ins | The companion sends a short check-in | Yes |
| Joining date not confirmed, joining in 10 days or less | The companion asks for a one-tap confirmation | Yes |
| An open concern | The companion tells the candidate the recruiter has seen it and will be in touch; nothing about pay, dates or terms | Never |
| The candidate said they've arrived | Marked joined | Never |
| The candidate asked for a new joining date | The date moves, the journey is rebuilt and the candidate is told | Never |

- Every message Marley sends is a fixed template and still passes the output check (`src/lib/ai/guard.ts`); the companion never negotiates.
- Urgent cards (a high-priority concern, a candidate who may not join, joining in two days or less with something still open) come at once; with `MARLEY_MORNING_DIGEST` the rest wait for a morning card at the recruiter's local time (default 9:00, Monday to Friday). In-app only: nothing is emailed.
- With `MARLEY_UNDO`, candidate-facing steps wait out a hold window and can be cancelled with "undo that". A message that already went out can't be recalled; Marley says so and offers a correction card. Every step is in a plain-words log with masked recipients.
- Every preference can be changed by telling Marley: typed tool functions with descriptions and the sentence Marley says back are in `src/lib/marley/tools.ts`; the Marley page uses the same functions.
- Recurring questions and repeated manual messages are learnt per recruiter only. An accepted manual-message offer becomes a **personal journey step** (`CampaignStep.ownerUserId`), planned and sent by the existing scheduler for that recruiter's joiners only.
- Code: `src/lib/marley/`; page: `src/app/(app)/marley/`. Held sends are released on the 5-minute scheduler tick, so a held message goes out within about five minutes after its window.

### Upgrading an existing deployment
- Apply `migrations/0003_joining_assurance_next.sql` and `migrations/0004_marley.sql` (both add columns and tables only).
- Set every channel secret you use (see Inbound webhooks) before deploying; webhooks without one are rejected. Move the inbound-email secret from the URL to a header.
- Links sent before this version use the older token format and stop working unless `LEGACY_LINK_TOKENS` is on. Either issue new links per candidate (candidate page → Manage link → Issue new link, optionally sending it), or re-issue in bulk and re-send:
  ```sql
  UPDATE "Candidate" SET "portalToken" = lower(hex(randomblob(32))) WHERE length("portalToken") < 43;
  UPDATE "WelcomeMessage" SET "token" = lower(hex(randomblob(32))) WHERE length("token") < 43;
  ```
  then turn `LEGACY_LINK_TOKENS` off.
- Check user roles: teammates who manage settings, API keys or webhooks need the `admin` role.
- Register your numbers and addresses under Settings → Your numbers and addresses.

## Deploying to Cloudflare

Deployment uses **Cloudflare Workers Builds**: Cloudflare builds and deploys every push to `main`, and other branches get preview URLs. GitHub Actions (`.github/workflows/ci.yml`) only runs the checks.

Requires the **Workers Paid** plan ($5/month); the free plan's 10 ms CPU limit is too low for password hashing and AI reply handling.

### One-time setup
1. **Database:** already created (`pofu`, primary location eastern North America) and referenced in `wrangler.jsonc`. To recreate it: `npx wrangler d1 create pofu --location enam`, then put the new `database_id` into `wrangler.jsonc`.
2. **Connect the repo:** Cloudflare dashboard → Workers & Pages → Create → Import a repository → `IntalentAI/POFU`, then under the Worker's Settings → Build set:
   - Build command: `npm test && npx opennextjs-cloudflare build` (Workers Builds runs `npm clean-install` first)
   - Deploy command: `npx wrangler d1 migrations apply pofu --remote && npx opennextjs-cloudflare deploy`
   - Production branch: the branch that contains `wrangler.jsonc`.
3. **Set the secrets** on the Worker:
   ```bash
   openssl rand -base64 48 | npx wrangler secret put AUTH_SECRET
   npx wrangler secret put APP_URL        # e.g. https://pofu.<your-subdomain>.workers.dev
   ```
4. **Optional demo data:** `npm run db:seed && npm run db:seed:remote` loads the Acme demo workspace into production.

You can also deploy by hand with `npm run deploy`, which runs the remote migrations, then builds and deploys.

### Migrations on D1
D1 always enforces foreign keys, so a migration that rebuilds a table (`DROP TABLE` + recreate, which `prisma migrate diff` generates for some column changes) would **cascade-delete** related rows. Review every generated migration and keep it to `ALTER TABLE … ADD COLUMN` / `CREATE TABLE` (see `migrations/0002_phase2.sql`).

### Schema changes
Edit `prisma/schema.prisma`, then generate the next D1 migration from the difference with your local database:
```bash
npm run db:diff > migrations/0002_describe_change.sql
npm run db:migrate:local
```
Workers Builds applies new migrations to production on the next deploy.

### Things to know
- **D1 has no multi-statement transactions.** Prisma runs nested writes (for example a journey together with its steps) as separate statements. The app is written so that this doesn't matter.
- **Backups:** D1 Time Travel can restore the database to any minute in the last 30 days (`npx wrangler d1 time-travel restore pofu --timestamp=…`).
- **Data location:** the database's primary copy is in the US (eastern North America). Read replication is off, so data isn't copied to other regions.

## Integration API

Create an API key under Settings → API & webhooks.

```
POST  /api/v1/candidates          enroll on offer acceptance (idempotent on externalId)
GET   /api/v1/candidates          ?status=&readiness=
GET   /api/v1/candidates/:id      id or externalId
PATCH /api/v1/candidates/:id      { joiningDate, notifyCandidate, status: joined|dropped|offer_rescinded, reason }
```

`POST /api/v1/candidates` also takes an optional `priorEngagement` object (see "Engagement before the offer").

Outbound webhook events (HMAC-SHA256 signature in `x-intalent-signature`): `candidate.enrolled`, `candidate.confirmed`, `candidate.readiness_changed`, `candidate.joining_date_changed`, `candidate.status_changed`, `candidate.ready_for_onboarding`, `candidate.arrival_reported`, `concern.raised`, `concern.resolved`, `concern.sla_breached`.

## Architecture

```
src/lib/engine/   schedule (adaptive journey planner) · dispatcher (sends due engagements)
                  inbound (understand → act → reply) · readiness (explainable status) · actions
src/lib/ai/       Claude interpreter (structured output) · rules fallback · shared schema
src/lib/channels/ WhatsApp (Meta/Twilio) · SMS (Twilio) · email (Resend) · simulated mode
src/app/(app)/    recruiter app: Command Center, Candidates, Calendar, Analytics, Journeys, Settings
src/app/j/        candidate joining page (mobile-first, no login, tokenised link)
src/app/api/      integration API, cron tick, channel webhooks
worker.ts         Worker entry: the Next.js app plus the Cron Trigger handler
migrations/       D1 migrations (applied by wrangler)
```

Stack: Next.js 15 (App Router, server actions) on Cloudflare Workers via OpenNext, D1 with Prisma's D1 adapter, TypeScript, Tailwind CSS 4, and the Anthropic SDK.

## Scripts

`npm test` runs every file in `tests/` (`tests/security.test.ts`, `tests/joining.test.ts`, `tests/hrms.test.ts`, `tests/hrms-more.test.ts` and the `tests/marley-*.test.ts` files alongside the engine tests).

`npm run dev` · `npm run preview` (local Workers runtime) · `npm run deploy` · `npm test` (engine unit tests) · `npm run typecheck` · `npm run lint` · `npm run setup` · `npm run db:seed` · `npm run db:diff`

## Next (Phase 3 per brief)
Joining confidence scoring and predictive dropout intelligence (once there is enough outcome data), engagement-effectiveness analysis (e.g. does a manager welcome raise conversion?), advanced enterprise analytics, and native connectors for more HRIS/HCM vendors (BambooHR, Keka, HiBob, Zoho People, Personio and PeopleStrong are in place).
