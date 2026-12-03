---
title: Book consultation that just works — NGN/USD, Meet per booking, Google Calendar sync + patient accounts
date: 2026-12-01
status: draft for approval
---

# Book consultation — design

## Intent and why

You want Book Consultation to just work for Nigerians at home and abroad. A patient clicks Book, sees the right price for where they are, picks a consultation type, date and time, pays through a gateway, and everything after that is automatic: a fresh Google Meet link, saved and visible to you, the appointment in your Google Calendar, emails to both of you with a calendar invite, and reminders until it starts. Patients register with email + password and manage their own appointments from a patient dashboard.

Today most of the booking machine already exists (`src/app/(site)/book/page.tsx`, `BookingWizard`, `src/lib/booking/core.ts`, Paystack/Flutterwave init + webhooks, `.ics` download route, cron reminders). Sign-in today is admin-only (`requireAdmin`, single admin login, `src/lib/auth.ts`, `src/app/login/actions.ts`). Bookings are claimed by email link + access token (`src/app/(site)/booking/[reference]/page.tsx`). What is missing or wrong for your ask:

- Currency is NG → NGN, everyone else → USD (`src/lib/money.ts`). That matches your final call (NGN home, USD abroad), but USD price is optional and bank transfer is still offered.
- Meet is one permanent link you paste in Settings (`private_settings.default_meet_url`), copied onto every booking — not generated per appointment.
- The doctor booking page (`src/app/dashboard/bookings/[id]/page.tsx`) does not show the Meet link clearly. Schedule has no Google event reference.
- `.ics` exists as a download (`src/app/booking/[reference]/calendar.ics/route.ts`) but is never attached to emails (`src/lib/notify/send.ts` sends via Resend without attachments).
- Reminders are configurable hours (default 24, 1) via `src/app/api/cron/maintenance/route.ts`, not fixed at 24h / 1h / 2min.
- Patient fields are name, email, phone, optional WhatsApp, optional reason. No age, gender, address.
- No patient accounts, no self-serve reschedule/cancel, no refund path.

## Goals

- Patient in Nigeria sees naira (₦). Patient anywhere else sees dollars ($). Decided on the server from visitor location (`getVisitorCurrency` / `currencyFromRequest`): edge headers first, then a server-side IP-based country lookup, then default NGN when location still can't be determined. Never chosen by the patient.
- Every consultation type has both prices set by you in dashboard Services. USD required (no "Not set" fallback). Free is per currency and controlled from the dashboard: if the price in the visitor's currency is 0, that booking is free (e.g. NGN 0 = free in Nigeria while USD 25 stays paid abroad). Price control stays in dashboard Services only.
- All paid bookings go through a payment gateway (Paystack and/or Flutterwave). No bank-transfer path, no manual confirm. Legacy transfer rows from before the gateway-only switch stay readable in the dashboard but can no longer be created or confirmed.
- Gateway choice is configurable in dashboard Payments: Paystack on/off, Flutterwave on/off, plus "show both / Paystack only / Flutterwave only" when both are live. If only one gateway is set, patients go straight through it. If both are set, default is patient chooses unless you restrict to one. If display mode points at a disabled gateway, treat as misconfiguration and fall back only when mode is "both"; otherwise block paid booking. You confirm live USD setup on both gateways before deployment.
- Gateway choice is configurable in dashboard Payments: Paystack on/off, Flutterwave on/off, plus "show both / Paystack only / Flutterwave only" when both are live. If only one gateway is set, patients go straight through it. If both are set, default is patient chooses unless you restrict to one. If display mode points at a disabled gateway, treat as misconfiguration and fall back only when mode is "both"; otherwise block paid booking. You confirm live USD setup on both gateways before deployment.
- When no gateway is usable for a paid booking (both off, misconfigured display, or USD not live on the gateway): block paid booking with a clear "payment unavailable, try later / contact me" message, but free bookings still work. Manual refunds done on the provider dashboard are marked complete by you in the dashboard; the patient sees "refunded".
- Flow: consultation type → date + time (15-minute grid, patient timezone) → biodata + contact → pay → confirmed. Guest booking allowed; account creation offered at confirmation with the same email.
- Patient accounts: email + password registration and sign-in (separate from admin login), `/account` area with upcoming/past appointments, reschedule, cancel, join links, receipts. One person per account: each account holds a single patient profile (name, age, gender, phone, address, email) and its bookings belong to that person; booking for someone else needs a separate account/email. Guest bookings link to an account by email match only after that email is verified (sign-in / confirmation click); token links keep working for guests mid-flow. Returning patients reuse saved biodata.
- Reschedule: patient can move their own booking up to 5 hours before start (grid + double-booking exclusion still apply, Google event updates). You can reschedule any upcoming confirmed booking from the dashboard — including link-pending and no-show — even inside the 5h patient cutoff; past, cancelled, or refunded bookings are re-booked, not moved. Every reschedule sends the patient an email + updated Google event + new `.ics`.
- Cancel + refund: patient cancels free before 24h to start (full gateway refund). Inside 24h they lose 20% (refund 80% via gateway API, manual fallback from provider dashboard if API fails, clearly messaged). When you cancel from the dashboard: full refund always. Only you cancel from dashboard otherwise; patient gets cancellation email either way.
- On payment confirmation, the app creates a Google Calendar event with the patient as attendee and a fresh Meet link (`conferenceData`), saves `meeting_url` + Google event ID on the booking. Google's own invite email is suppressed (`sendUpdates: none`); our confirmation email + `.ics` is the sole invite. If Google fails after payment: confirm as paid, hold the slot, retry automatically, alert you, send patient the link once ready. Never silently linkless. If you disconnect or switch calendars later, existing events + Meet links stay as-is; only new bookings stop syncing.
- Entire app calendar synced: every confirmed booking exists as an event in one dedicated Google Calendar you choose at connect time. Reschedule updates the event, cancel deletes/marks it. Dashboard schedule stays the source for open hours; Google is the mirror plus your place to join.
- On confirmation: you get an email ("New booking: name — service, when, reference, contact, link + Google event link"), patient gets confirmation email with details + Join link + `.ics` attached (and inline Add to Google Calendar link).
- Reminders at exactly 1 day (24h), 1 hour, and 2 minutes before start, by email. Tracked in `reminders_sent` so each fires once. WhatsApp follows the existing toggles if on, but email is the guaranteed channel.
- Required patient fields before pay: full name, age (number), gender (Female / Male / Other / Prefer not to say), phone, email, address. Reason for visit stays optional. Phone hint keeps "include country code if outside Nigeria".
- Free bookings (price 0 in the visitor's currency) skip payment and confirm immediately with Meet link + calendar event + emails.

## Non-goals

- Pounds, euros, or any third currency. We stay NGN + USD. No currency picker.
- Bank transfer / manual verification UI for new bookings (removed — gateway-only for new bookings). `awaiting_verification` and `pending_verification` survive only as read/confirm states for legacy in-flight transfer rows; no code path creates them.
- Two-way sync (personal Google events blocking app slots) in this pass, unless the builder finds it free via `freebusy.query`.
- Changing the 15-minute grid, availability rules model, notes, or articles.

## Anti-goals

- A booking that takes money but has no Meet link or calendar event is a failure even if the payment reads "paid" — hence confirm-paid + retry + alert, never drop.
- Same permanent Meet link for everyone would be a failure — each paid booking gets its own link from Google.
- A reminder system that spams or double-sends (especially the 2-minute one) is a failure.
- Prices the patient can tamper with (client-sent currency/amount) would be a failure — server re-derives price from service + geo.
- Duplicate invites (Google's + ours) would be a failure — suppress Google's.
- Showing one patient's history, receipts, or biodata to an unverified email match would be a failure — link only after verification, one person per account.

## Constraints

- Stack: Next.js 16, React 19, Luxon, Supabase. Per AGENTS.md read `node_modules/next/dist/docs/` before writing code; heed deprecation notices.
- Geo: headers (`x-vercel-ip-country` → Cloudflare → `x-country-code` → `GEO_DEFAULT_COUNTRY`) first, then server-side IP country lookup, then default NGN (`src/lib/geo.ts`). Keep server-side decision in `submitBooking`.
- DB today: `services.price_ngn_kobo`, `price_usd_cents nullable`, `bookings.currency in ('NGN','USD')`, `bookings.meeting_url`, `reminders_sent jsonb`, exclusion `no_double_booking`. Needs migration: `price_usd_cents NOT NULL` (after backfill with real prices from dashboard — never placeholder 0), `bookings.google_event_id text`, `bookings.patient_age int`, `patient_gender text`, `patient_address text`, `bookings.user_id uuid references auth.users`, `bookings.refund_status / refund_amount_minor / cancelled_by`, Google OAuth tokens store (new table or `integration_secrets`: `google_refresh_token`, plus connected calendar ID + connected email in `private_settings` or new columns). RLS: patients read own bookings only (by `user_id`, one person per account); admins keep full access.
- Auth: Supabase Auth email+password for patients; keep `requireAdmin` / `is_admin()` untouched for `/dashboard`. New `requirePatient` helper + `/account` layout separate from dashboard layout. Email verification required before linking guest bookings.
- Payments: Paystack init takes `currency` already; charging USD needs USD enabled on the Paystack account (note already in Settings UI). Flutterwave takes major units. Webhooks verify amount + currency before settle — keep that check. Refunds via gateway API (Paystack/Flutterwave refund by reference), record status, manual fallback marked in dashboard.
- Email: Resend via `src/lib/notify/send.ts` — needs attachment support added (`.ics` as `attachments: [{ filename, content }]`). Keep "failures logged, never thrown" so mail never blocks confirmation.
- Cron: `src/app/api/cron/maintenance/route.ts` via pg_cron, Bearer `CRON_SECRET`. The 2-minute reminder needs the cron running every minute; document the schedule change. Keep "skip a reminder that would arrive after a tighter one" logic extended to the 2-minute send.
- Secrets via `integration_secrets` (AES-256-GCM) + `src/lib/secrets.ts`, never in client code.
- Tests: `vitest run`, `tsc --noEmit`, eslint per package.json.

## Approaches considered

### A — Full build now: accounts + gateway-only + Google per-booking Meet + sync (picked)

Patient sign-up/sign-in with email + password, `/account` dashboard (upcoming/past, reschedule ≤5h rule, cancel 24h/20% rule, join links, receipts). Guest can still book, then claim with same verified email. Strict one-person-per-account model. NGN/USD geo pricing with IP fallback to NGN, gateway chooser config, both prices required with per-currency free-at-0, Google event (patient as attendee, invites suppressed) + fresh Meet per paid booking with retry, our email + `.ics` sole invite, fixed 24h/1h/2min reminders, full biodata required.

Trades off the biggest single build, but matches the patient-dashboard ask and avoids rebuilding booking pages twice. You picked A.

### B — Booking first, accounts second (rejected)

Ship gateway-only + Google sync + reminders + biodata first on the existing email-link system, then add accounts and self-serve reschedule/cancel as phase 2. Sooner correct payments, but patients email you to move/cancel until phase 2, and bookings migrate onto accounts later. Rejected because your 5h / 24h / 20% rules need a home now. You picked A.

### C — Code-lookup instead of passwords (rejected)

No passwords: "my bookings" page where patients enter email + get a code. Less auth to maintain, but weaker for reusable biodata and a real dashboard, and works against the registration asked for. Ruled out.

### Currency call (decided)

NGN for Nigeria, USD everywhere else, gateway-only. Keep NG → NGN else USD with IP fallback then NGN default, make `price_usd_cents` required in `saveService` + Services UI, remove `bank_transfer` from `enabledMethods` and the wizard.

## Decisions made with you

- Approach A full build.
- NGN home, USD abroad; headers → IP lookup → NGN default. Gateway only — Paystack/Flutterwave, no transfer. Gateway display configurable (both / one); default to available. You confirm USD live on both before deployment. No gateway usable → block paid with clear message, free still works.
- Prices managed in dashboard Services; both NGN + USD required; 0 in the visitor's currency = free. You set real prices (seed $15/$25/$45 are placeholders).
- Patient fields: full name, age, gender, phone, email, address. Reason optional.
- Reminders 24h / 1h / 2min by email with `.ics`; Google invite suppressed, patient kept as attendee.
- Google fails after payment → confirm paid + auto-retry + alert you + late link to patient. Disconnect leaves old events alone.
- Reschedule: patient up to 5h before; you can move any upcoming confirmed (incl. link-pending/no-show) even inside 5h; past/cancelled/refunded re-book. Patient always gets email + updated event + new `.ics`.
- Cancel: patient free before 24h (full refund), 20% fee inside 24h (auto gateway refund of 80% + manual fallback); your cancels always full refund; cancellations emailed both sides; manual refunds marked complete in dashboard.
- Accounts: email + password, one person per account, patient dashboard to manage appointments. Guest booking allowed, links by email only after verification.
- Audience: Nigerians at home and abroad.

## What's left to the builder

- Google connect: OAuth flow, scopes (`calendar.events`, no full-mail), token store + refresh, "connected as X / calendar Y / disconnect" in Settings. Default primary calendar, allow picking one. Event insert with patient attendee + `sendUpdates: none`.
- Event lifecycle: create on confirm (free + paid), update on reschedule, delete on cancel. Failure queue/retry for Meet creation; patient-facing "link pending" state + email when ready; doctor alert on failure. Disconnect/switch: retain old events, stop new sync.
- Backfill: existing confirmed bookings — create events for future ones only; historical without events. Legacy `default_meet_url` bookings keep their link.
- `saveService` validation: USD required, both ≥ 0; free-at-0 per currency; migration to backfill real USD before NOT NULL (coordinate prices with owner, never placeholder 0).
- Wizard: age (number, sensible range), gender select, address required textarea/text. Server `bookingInput` zod update + row carry. Keep grid + hold logic. Prefill from patient profile when signed in; signed-in bookings use the single account profile.
- Accounts: Supabase Auth patient sign-up/login/reset + email verification, `requirePatient`, `/account` pages (list, detail, reschedule, cancel), link guest bookings by verified email only, RLS (own `user_id` bookings only), guest-token links keep working. One profile per account enforced.
- Refunds: gateway refund API by provider + reference; 100% vs 80% by 24h rule computed server-side from `start_at`; doctor-cancel always 100%; `refund_status`/`refund_amount_minor`/`cancelled_by` bookkeeping; manual-fallback marking in dashboard; cancellation emails both sides; dashboard shows refund state.
- Payments UI: per-gateway on/off + currency checkboxes (informational, must match provider dashboard) + display mode (both / paystack-only / flutterwave-only); `enabledMethods(priv, currency, displayMode)` with misconfiguration fallback; wizard shows choice or single gateway; paid-blocked empty state + free still works.
- Geo: add server-side IP country lookup fallback in `src/lib/geo.ts` before NGN default; keep `submitBooking` server-side decision.
- Emails: Resend attachments for `.ics`; confirmation to patient (Join link + `.ics` + booking/account link), notification to `site_settings.contact_email` (Join link + Google event link). Keep WhatsApp as today.
- Reminders: fixed `[24, 1, 0.033]` (2 min) default; cron every minute; guard late-confirmation triple-fire.
- Dashboard: booking detail shows Meeting link (join), Google event link, calendar status, refund state + mark-manual-refund action; bookings list/schedule show Meet icon state. Services copy: "Outside Nigeria (USD)".
- Tests: currency mapping + IP fallback + NGN default, per-currency free-at-0 validation, gateway-only + display-mode methods + paid-blocked state, booking creates event + saves link, Google-fail retry path, reschedule window enforcement (patient 5h, doctor override) + event update + email, cancel windows + 80/100% refund calc + doctor-cancel full refund, `.ics` attachment present + Google invite suppressed, each reminder fires once, biodata required server-side, patient RLS (own bookings only) + unverified-email link blocked.
