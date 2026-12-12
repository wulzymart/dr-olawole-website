---
title: Personal brand engine + care plan product
date: 2026-12-12
status: draft for approval
---

# Personal brand engine + care plan product

## Intent and why

Dr Olawole wants to be known, not just booked. The site already contains a
complete clinic (booking, scheduling, payments, encrypted consultation records)
and a complete content studio (articles, AI suggestions, keyword research,
social publishing, inbox, analytics). What it does not contain is a brand: the
public pages are a polished shell with placeholder copy, the clinic sells only
one-off consultations, and nothing captures a visitor who is not ready to pay.

The goal is to grow three engines in a deliberate order:

1. **Media** (now): two short videos a week plus a weekly newsletter, so the
   name travels and an owned audience accumulates.
2. **Clinic** (now, kept and tuned): the existing booking and scheduling system
   stays, with an ongoing care plan as the main product and one-off
   consultations as the entry point for new and guest clients.
3. **Authority** (later, on top): speaking, media appearances and partnerships
   with brands, NGOs and community advocates, once there is an audience to
   point at.

The site is the hub that turns attention into three things: booked care, an
email list, and enquiries from partners.

## Goals

- Two published short videos per week, sustained, produced through the studio.
- A public site that reads as a brand and converts: care plan, one-off booking,
  newsletter, watch, speaking, articles.
- Care plan memberships sold, renewed and managed end to end (patient account,
  dashboard, payments, notes).
- A newsletter capturing visitors into an owned list with consent.
- A speaking and partnership surface that can be pitched from day one.
- Measurement: a weekly content review and a monthly business review from the
  dashboard.
- No regression to the existing booking, scheduling, payment or consultation
  record behaviour.

## Non-goals

- Paid ads (Google, Meta, TikTok) in this phase.
- Long-form video, a podcast, or a second doctor/practice.
- A mobile app; the site is responsive web only.
- A third currency; NGN for Nigeria, USD elsewhere stays.
- Gateway subscription billing in the first build (see approaches; renewal
  invoices first).
- Full CRM or marketing automation; the assistant and existing tables stay the
  working surface.
- Sending newsletter campaigns from the app in phase 1 (capture and export
  first; a broadcast composer is phase 2).

## Anti-goals

These are failures even if everything else ships:

- Any identifiable patient information, screenshot or story without written
  consent in content. Care is private.
- Fear-mongering, guaranteed outcomes, or "book now or else" medical copy. The
  content educates; it does not solicit.
- A care plan that takes money and then leaves a member unable to reach care or
  see what they bought.
- A newsletter that cannot be unsubscribed from in one click, or that is sent
  without consent (double opt-in required).
- A booking that regresses while the care plan ships.
- Burnout by spreading across five platforms. Two videos a week on the chosen
  platforms beats nine platforms for two weeks.

## Constraints

- Stack: Next.js 16.4.6, React 19, PostgreSQL 18 via Drizzle, Better Auth 1.7.29,
  Paystack/Flutterwave, Resend, S3-compatible media. Read
  `node_modules/next/dist/docs/` before writing Next.js code (AGENTS.md).
- One person does the clinical work and the content. Everything must be
  batchable into a few hours a week.
- Professional ethics: MDCN advertising rules for doctors in Nigeria, no
  patient solicitation, no outcome guarantees, no testimonials that imply
  clinical results. Patient-adjacent testimonials need consent and review.
- Data protection: Nigeria Data Protection Act for subscriber and patient data;
  consent, unsubscribe, retention and encryption stay as the existing
  consultation records already enforce.
- WhatsApp care access is within stated hours only and is not emergency care;
  emergencies route to local services. Every care plan page says this.
- Prices are the owner's call. Any number in this document is a placeholder and
  must never ship as-is.
- Existing invariants stay: server-side price derivation, verified webhook
  amounts, no double booking, encrypted consultation records, admin-only
  dashboard.

## Approaches considered

### Growth engine

- **Clinic-first** (rejected): optimize booking and local SEO. Soonest revenue,
  but no brand, and speaking or partnership invitations do not come to a
  well-ranked clinic page.
- **Authority-first** (deferred): LinkedIn and outreach to podcasts, NGOs and
  events. High-value collaborations, but slow reach and harder to pitch with no
  audience proof.
- **Media-first** (picked): one video engine plus a newsletter, with the site as
  the hub. Fastest path to visibility and to an owned audience, and it feeds the
  other two later. Authority is layered on once there is proof.

You picked media-first, 2 videos/week, keeping the clinic.

### Care plan billing

- **A. Renewal invoices** (picked for the first build): each period is a normal
  one-off gateway payment. The app tracks the period, emails renewal links at
  7/3/1 days, applies a 7-day grace period, then pauses. Works identically on
  Paystack and Flutterwave and reuses the verified webhook path.
- **B. Gateway subscriptions**: Paystack plans / Flutterwave payment plans with
  automatic charging. Hands-off renewals, but gateway-specific code, dunning,
  card-update UX, and uneven USD support; a larger build.
- **C. Prepaid bundles**: 3/6/12 months paid upfront. Good cash flow and low
  admin, but not recurring by nature; can be an add-on later.

A ships first; B replaces it when renewals justify the work; C is optional.

### Care plan data model

- **Separate tables** (picked): plans, memberships, invoices. A membership has a
  period, a status lifecycle and renewal history that a consultation service
  does not.
- **Extend `services`** (rejected): forcing an interval and membership fields
  into the consultation catalog would leak into the booking grid, duration and
  slot rules that every service currently obeys.

### Video library on the site

- **Curated `videos` table** (picked): an admin adds the title, platform, URL,
  thumbnail and feature flag. Clean public page, no platform coupling.
- **Auto-import from YouTube RSS**: free, but only one platform and no
  curation.
- **Reuse studio posts**: no extra entry work, but couples the public site to
  social tables and shows text posts that are not videos.

## The design

### 1. Brand layer

**Positioning statement (used across the site and profiles):**

> Dr Olawole is a family medicine doctor in Lagos who makes health make sense
> for everyone, wherever they live, and coordinates real care for people who
> want one trusted doctor in their corner.

**Content pillars** (each video belongs to exactly one):

1. Everyday health, explained: symptoms, prevention, myths, "when should I worry".
2. Living well with a condition: hypertension, diabetes, asthma, mental health.
3. Family and life-stage health: children, women's and men's health, older parents.
4. Navigating care at home and abroad: when to see a doctor, emergencies,
   costs, travel health, diaspora questions.
5. The doctor's life and the profession: training, speaking, partnerships,
   building in public. This is the pillar that grows authority and collabs.

**Voice rules:** plain words, specific advice, no fear, always end with what to
do next, no patient stories without consent, and a standing "this is education,
not a substitute for care" line on every health post.

**Fill the existing settings** (Dashboard → Settings) rather than new fields:
headline, tagline, short bio, about, approach, experience, education,
interests, socials, contact email, phone, WhatsApp, location. The current copy
("Know the facts. Live healthier.") is a placeholder; replace it with the
positioning above in the owner's own words.

### 2. Content engine: two videos a week

**Cadence:** Tuesday and Friday publish. One video from pillar 1-4 (health
education, the growth engine), one from pillar 5 or a deeper health topic (the
trust and authority engine). Batch-shoot four videos in one 90-minute session
every two weeks.

**Weekly rhythm (owner's time, not code):**

- Monday 20 min: pick two ideas from the studio backlog, write hooks.
- Wednesday 90 min: batch record and edit.
- Tuesday/Friday 10 min: publish through the studio; copy to LinkedIn.
- Sunday 20 min: review analytics, note what worked.

**Formats to rotate** (keeps the feed from repeating):

- 60-second answer: one question, one clear answer, one action.
- Myth vs fact: a common belief, the correction, the evidence in one line.
- Three signs: three red flags and when to seek care.
- What I would do if it were my parent: the human framing.
- Ask a doctor: answer a follower question (no identifying details).
- Behind the scenes: clinic, training, speaking, collaborations (pillar 5).

**Script template** (built into the editor/assistant prompt): hook in the first
3 seconds, context in one line, three beats, one action, one soft CTA ("full
explanation on the site" / "book if you want to talk it through").

**Distribution via the existing social studio:**

- Primary: Instagram Reels and YouTube Shorts (reach + search, home and abroad).
- Secondary: TikTok (same vertical), LinkedIn (native video 1-2x/month plus a
  text post for every video; this is where partners and NGOs see you).
- X/Threads/Facebook: repurpose text only, do not add a new video obligation.

**Repurposing chain** (one video feeds four assets): video → LinkedIn text post
→ article every second week (editorial studio) → weekly newsletter.

**Backlog:** use the existing `social_ideas` table (inbox/used/archived) as the
idea bank. No new table.

### 3. Public site changes

Keep the design language and components. This is additive and copy-level.

**Navigation** (`src/components/site/header.tsx`): Consultations, Care plan,
Watch, Articles, About. Speaking lives in the footer and on About until the
authority phase. Keep "Book a consultation" as the primary button, and add
"Join the care plan" as a secondary in the care plan section.

**Home page order** (conversion-first):

1. Hero with the positioning headline, primary "Join the care plan", secondary
   "Book a one-off", and a tertiary "Watch" link.
2. Credential strip (exists).
3. Care plan section (new): what a member gets, price, join.
4. Consultations (exists) with "first time? start here" framing.
5. How booking works (exists).
6. Watch strip (new): three latest featured videos, link to `/watch`.
7. Approach + About (exists).
8. Articles (exists).
9. Testimonials (new, consent-gated).
10. FAQ (new, with FAQPage structured data).
11. Newsletter (new).
12. Closing CTA with both care plan and one-off.

**New pages:**

- `/care-plan`: what it is, who it is for, what is included, price, how renewal
  works, emergency disclaimer, join and FAQ.
- `/watch`: grid of videos by pillar, platform links, newsletter CTA.
- `/speaking` (authority phase): topics, formats, past engagements, media kit
  download, enquiry form.
- Keep `/book`, `/articles`, `/about`, `/account` as they are, with the
  adjustments below.

**New small features:**

- `videos` table + dashboard manager + `/watch` + home strip.
- `faqs` table + dashboard manager + FAQ section with `FAQPage` JSON-LD.
- `testimonials` table + dashboard manager + home/care-plan section; a
  `consent_confirmed` flag is required before a testimonial is visible.
- `subscribers` table + double opt-in + footer/article/home forms + one-click
  unsubscribe + dashboard list/export.
- Speaking settings stored as a typed JSON value in `site_settings` (topics,
  formats, past engagements, media kit URL, enquiry email), edited in Settings.
- Speaking enquiry form with honeypot and rate limit, mailed through Resend to
  the contact address.

**SEO:** add `/care-plan`, `/watch`, `/speaking` to `INDEXABLE_SITE_PATHS` and
the sitemap. Add `VideoObject` for videos, `FAQPage` for FAQs, keep
`Physician` on home, and add the care plan as a `Service`/`Product` offer.

### 4. Care plan product

**The offer (owner confirms the final package and price):**

- One included 30-minute video consultation each month.
- Priority booking slots.
- Care coordination: referral letters, test-result review, prescription
  refills, specialist and hospital navigation.
- WhatsApp messaging access during stated working hours (not emergency care).
- A written care summary after each consultation (the existing encrypted
  record, published summary).
- Member rates on extra consultations.

One tier to start; a family tier can follow.

**Data model (Drizzle, new migration):**

```
care_plans
  id uuid pk, name, slug unique, summary, description,
  price_ngn_kobo int, price_usd_cents int, interval_months smallint default 1,
  included_consults smallint default 1, member_discount_percent smallint default 20,
  benefits jsonb, is_active bool, sort_order int, created_at, updated_at

memberships
  id uuid pk, user_id uuid -> user (required),
  plan_id uuid -> care_plans,
  plan_name text, status text,
  currency text check in ('NGN','USD'), amount_minor int,
  current_period_start, current_period_end, renews_at,
  cancel_at_period_end bool default false,
  started_at, cancelled_at, cancelled_reason, created_at, updated_at
  check status in ('pending_payment','active','past_due','paused','cancelled','expired')
  unique index on user_id where status in
    ('pending_payment','active','past_due','paused')

care_plan_notes
  id uuid pk, membership_id uuid -> memberships (cascade),
  author_id uuid -> user, revision int, draft_ciphertext text,
  published_ciphertext text, published_at, created_at, updated_at
  check (published_ciphertext is null) = (published_at is null)

membership_invoices
  id uuid pk, membership_id uuid -> memberships (cascade),
  reference text unique, amount_minor int, currency text,
  status text check in ('pending','paid','failed','refunded','waived'),
  period_start, period_end, paid_at, payment_method, created_at

bookings.membership_id uuid -> memberships (set null)
```

Add a `care_plan_notes` table that reuses the existing consultation crypto
helpers (`src/lib/consultations/crypto.ts`), keyed by membership, rather than
making `consultation_records.booking_id` nullable. The clinical record stays
booking-bound; care-coordination notes stay membership-bound and encrypted the
same way.

**Flow:**

1. Visitor opens `/care-plan`, chooses NGN or USD by location (same geo rule as
   booking), signs in or creates a patient account (Better Auth), and pays the
   first period through the existing gateway chooser.
2. The verified webhook activates the membership for one period and sends a
   welcome email with what is included and how to reach care.
3. The member books an included consultation: the wizard shows "1 included this
   period" when the allowance is unused, member rate otherwise. Allowance is
   counted inside a transaction that locks the membership row.
4. The member sees the membership in `/account`: status, period end, included
   consultation remaining, renew, cancel request, and care plan notes summary.
5. Renewal: a cron job creates a pending invoice 7 days before `renews_at`,
   emails 7/3/1 days, allows payment from `/account` or a token link, and grants
   a 7-day grace period. After grace the status becomes `paused`; bookings stay
   possible at normal rates, member access ends.
6. The dashboard gets `/dashboard/care-plans`: member list and filters, detail
   with period history, invoices, pause/cancel/waive, and encrypted notes.

**Payments:** reuse the existing Paystack/Flutterwave init and webhook
verification. Invoices are identified by `reference`; the webhook matches a
membership invoice before booking references. Amount and currency are verified
server-side. Refunds follow the same manual/API split as bookings.

**Booking adjustments:** `bookings.membership_id`, allowance check, member
pricing, priority slot visibility (members see held-back slots before public
release, configured in scheduling settings). No change to the 15-minute grid,
availability rules, no-double-booking, reminders or consultation records.

**Account adjustments:** membership card on `/account`, renew page, and care
plan notes read-only view (published summaries only, like consultation
records).

### 5. Authority phase (starts once the media engine runs)

- `/speaking` page with a media kit (photo, bio in three lengths, topics,
  formats, past engagements, contact).
- A `partner_leads` table and `/dashboard/partners` page: organisation, type
  (brand/NGO/community/podcast/event), contact, link, stage, next action date,
  notes. Three outreach touches a week from this list.
- LinkedIn as the authority channel: one post per video, plus a monthly
  "what I learned" post and speaking announcements.
- Partnership assets: one-page PDF media kit generated from the speaking
  settings, and reusable pitch paragraphs (collab, event, podcast).
- Public proof as it happens: `engagements` already exists in the site
  settings; fill it as talks and features are confirmed.

### 6. Measurement

**Weekly (20 min, content):** follower change, top three videos by views and
saves, inbox questions, what to repeat.

**Monthly (30 min, business):** from the dashboard, bookings and revenue,
care plan active members and MRR, new and total subscribers, top articles,
speaking or partner conversations.

Add a compact brand summary to `/dashboard`: active members, MRR, new
subscribers this month, bookings this month, and this week's scheduled content.
Data comes from the database plus the latest social follower snapshot; no new
analytics vendor.

**Twelve-month targets (owner adjusts):** 100 videos published, 500 newsletter
subscribers, 30 active care plan members, 4 speaking engagements, 2 brand or NGO
partnerships.

## Decisions made with you

- Media-first engine, two videos a week, clinic kept and tuned.
- Care plan is the main product; one-off consultations stay as a separate
  option for new clients and guests.
- Authority layered on gradually.
- Weekly newsletter, captured on the site (I proposed it; you did not object).
- NGN home / USD abroad stays.

## Details settled after the builder review

These were open in the first draft. I settled them following the existing
patterns; check them while reading and correct any you disagree with.

1. **How a member booking enters the pipeline.** It uses the normal
   `createBooking` path with the service the member picks, so duration, mode and
   the slot grid come from that service. An included consultation is
   `amount_minor = 0`, `payment_status = 'waived'`, `payment_method = 'free'`
   (both values already exist in the check constraints). A member-rate booking
   is a normal paid booking whose server-derived amount is the service price
   minus `member_discount_percent`, rounded down to the minor unit. The
   allowance is counted from `bookings.membership_id`: a booking with status
   `pending_payment` or `confirmed` reserves one, `completed` or `no_show`
   consumes it, and `cancelled` or `expired` releases it. The count and insert
   happen in one transaction that locks the membership row, so two holds cannot
   overspend the allowance.

2. **Membership lifecycle.** `pending_payment` is the first invoice, unpaid,
   and expires after 24 hours. `active` means the current period is paid.
   `past_due` means the renewal date passed but the member is inside the 7-day
   grace period and keeps access. `paused` means grace ended or the owner
   paused it: member access ends, but included consultations already confirmed
   are still honoured (care first). `cancelled` is a voluntary cancel that
   takes effect at period end (`cancel_at_period_end`), then terminal.
   `expired` is 30 days paused without payment, terminal. Paying an outstanding
   invoice while `past_due` or `paused` reactivates per rule 4. Only the owner
   can end access immediately, and that refunds the unused period.

3. **Priority slots.** Members may book up to `max_advance_days` ahead. The
   public is capped by a new `public_advance_days` scheduling setting (default
   30, never above `max_advance_days`). No partial hold-back of slots, so a
   member never sees an empty calendar and a new client is not locked out.
   `computeSlots` takes the cap as an input; the rules and exclusion constraint
   are unchanged.

4. **Late renewal period start.** If payment lands before
   `current_period_end + grace`, the new period starts at `current_period_end`
   so the member does not lose days. If it lands after a pause, the new period
   starts at payment time. Allowances are per paid period, so a backdated period
   never grants a second allowance without a second payment.

5. **Member rate storage.** `care_plans.member_discount_percent` (0 to 100),
   set by the owner in Dashboard → Care plans, applied to any service in the
   member's currency. One number instead of per-service overrides.

6. **Care plan notes.** A separate encrypted table using the same keyring,
   rotation, retention and audit rules as consultation records, but its own
   associated-data namespace. The member sees only published notes in
   `/account`; the email says a summary is ready, never its contents. The
   owner's draft and published revisions work like consultation records.

7. **One live membership per user.** Enforced by the partial unique index
   above; older rows stay as history. A family tier later needs its own
   household model and is out of scope.

8. **Price changes.** Renewals charge the current `care_plans` price, not the
   stored `memberships.amount_minor` (a snapshot for display and MRR). A price
   change sends a 30-day notice email before it applies.

## Left to you (owner)

- Care plan price in NGN and USD, and the final list of what is included.
- Whether WhatsApp access is in the base plan or a higher tier.
- The headline, tagline and about copy in your own voice (I can draft; you
  approve).
- Video platform priority if you dislike the proposed mix.

## What's left to the builder

- Brand settings content and the home page reorder with the new sections.
- `videos`, `faqs`, `testimonials`, `subscribers` tables, migrations, dashboard
  managers, public sections, structured data and sitemap entries.
- Newsletter double opt-in, confirmation and unsubscribe routes, Resend
  templates, rate limiting, and the dashboard list/export.
- Care plan tables and migration, `/care-plan`, join and payment flow, webhook
  matching, membership activation, allowance check with row lock, member
  pricing and priority slots, `/account` membership UI, renewal cron and emails,
  `/dashboard/care-plans` with encrypted notes.
- Speaking settings, `/speaking`, the enquiry form with anti-spam, and the
  media kit content.
- `partner_leads` table and dashboard page (authority phase).
- Dashboard brand summary.
- Tests: membership activation from a verified webhook, allowance enforcement,
  renewal state machine (active → past_due → paused), unsubscribe, double
  opt-in, testimonial consent gating, FAQ/video structured data, booking
  regression suite.
