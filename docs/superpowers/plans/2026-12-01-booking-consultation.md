# Book Consultation Full Build Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship gateway-only NGN/USD booking with patient accounts, per-booking Google Meet + Calendar sync, fixed reminders, and self-serve reschedule/cancel with refunds.

**Architecture:** Server-derives price from geo on every booking; Supabase Auth separates admin (`requireAdmin`) from patient (`requirePatient`); Google Calendar is the Meet factory and mirror via a failure-retry queue; gateway webhooks remain the only paid-confirm path.

**Tech Stack:** Next.js 16, React 19, Luxon, Supabase (Auth + RLS + pg_cron), Resend email with .ics attachments, Paystack + Flutterwave gateways.

**Spec:** `docs/superpowers/specs/2026-12-01-booking-consultation-design.md`

## Global Constraints

- Read `node_modules/next/dist/docs/` before writing code per `AGENTS.md`; heed deprecation notices.
- Times snap to 15 minutes everywhere; durations are multiples of 15; site timezone (`site_settings.timezone`) rules display, UTC stores.
- Currency is server-decided: edge headers → server IP lookup → default `NGN`; patient never chooses.
- Server re-derives price from service + geo on create and on webhook settle; never trust client amount/currency.
- Secrets live in `integration_secrets` (AES-256-GCM) via `src/lib/secrets.ts`; never in client code or logs.
- Email failures are logged, never thrown; mail never blocks booking state changes.
- Cron route requires `Authorization: Bearer CRON_SECRET`; cron runs every minute for the 2-minute reminder.
- Google event inserts use patient attendee + `sendUpdates: none`; our email + `.ics` is the sole invite.
- One person per account; guest bookings link by email only after that email is verified.
- Tests: `vitest run`, typecheck `tsc --noEmit`, lint `eslint`.

## Review Focus

- VPN/proxy visitor whose IP geolocates to the wrong continent gets charged in the wrong currency with no picker to fix it — expect explicit fallback copy and a support path, not a silent charge.
- Patient books in Lagos timezone then travels abroad; reminder + `.ics` times must stay anchored to the booked instant with both site-zone and patient-zone labels.
- Double-submit on pay/cancel/reschedule (double-click, back-button, webhook retry) must not double-charge, double-refund, or double-move — expect idempotent actions.
- Google OAuth revoked mid-day with 5 future bookings pending sync — expect bookings stay confirmed, retry queues, doctor sees actionable status, patients get links late rather than never.
- Refund API succeeds but webhook/cron marks it failed (or vice versa) — expect single `refund_status` source of truth reconciled by reference, not by UI clicks.

---

### Task 1: Database, types, and RLS

**Files:**
- Create: `supabase/migrations/20261202000001_booking_consultation_full.sql`
- Modify: `src/lib/types.ts`
- Test: `supabase/migrations/20261202000001_booking_consultation_full.sql` (apply + rollback check via local Supabase), `src/lib/types.ts` (via `tsc --noEmit`)

**Interfaces:**
- Consumes: existing `services`, `bookings`, `private_settings`, `integration_secrets` from `supabase/migrations/20261018000001_init.sql`.
- Produces:
  - `type GatewayDisplayMode = "both" | "paystack_only" | "flutterwave_only"`
  - `type RefundStatus = "none" | "pending" | "succeeded" | "failed" | "manual"`
  - `PrivateSettings.payments: { paystack: boolean; flutterwave: boolean; display_mode: GatewayDisplayMode }`
  - `PrivateSettings.google_calendar: { connected_email: string | null; calendar_id: string | null } | null`
  - `Booking` adds `patient_age: number | null`, `patient_gender: "Female" | "Male" | "Other" | "Prefer not to say" | null`, `patient_address: string | null`, `google_event_id: string | null`, `calendar_status: "none" | "pending" | "synced" | "failed"`, `user_id: string | null`, `refund_status: RefundStatus`, `refund_amount_minor: number | null`, `cancelled_by: "patient" | "doctor" | null`
  - `services.price_usd_cents: number` (NOT NULL after backfill)

- [ ] **Step 1: Write the failing check**

```sql
-- expect: services.price_usd_cents NOT NULL, bookings.google_event_id exists, patient RLS own-rows only
select column_name from information_schema.columns where table_name = 'bookings' and column_name = 'google_event_id';
```

- [ ] **Step 2: Run migration against a scratch database to verify it fails before the change**

Run: `supabase db push --dry-run` (or local `supabase migration up` on a test project)
Expected: FAIL — `google_event_id` column does not exist

- [ ] **Step 3: Implement migration `20261202000001_booking_consultation_full.sql`**

Add columns listed in Produces; backfill existing `price_usd_cents` NULLs only from dashboard-confirmed values (no placeholder 0 in code — migration raises if any NULL remains without an explicit value supplied at deploy time); add `patient_profiles` table (`user_id uuid PK references auth.users`, `full_name`, `age`, `gender`, `phone`, `address`, `email`); enable RLS: patients `select/update` own profile, `select` own bookings (`user_id = auth.uid()`), no insert/update/delete on bookings; keep `admins manage bookings` policy; add `google_oauth_states` table for OAuth CSRF (`state`, `admin_user_id`, `expires_at`); store Google tokens only in `integration_secrets` (`google_refresh_token`, `google_access_token` + expiry in same row JSON or separate keys — pick one and document in migration comments).

- [ ] **Step 4: Update `src/lib/types.ts` to match the new columns exactly**

Run: `tsc --noEmit`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261202000001_booking_consultation_full.sql src/lib/types.ts
git commit -m "feat: booking full-build schema, profiles, RLS"
```

### Task 2: Geo, pricing, and gateway gating

**Files:**
- Modify: `src/lib/money.ts`, `src/lib/geo.ts`, `src/app/api/geo/route.ts`, `src/lib/booking/core.ts` (`enabledMethods`), `src/app/dashboard/actions.ts` (`savePayments`, `saveService`)
- Test: `src/lib/money.test.ts`, `src/lib/geo.test.ts`

**Interfaces:**
- Consumes: `Currency`, `Service`, `PrivateSettings` from Task 1.
- Produces:
  - `currencyForCountry(country: string | null | undefined): Currency` (NG → NGN else USD; `""`/`"XX"`/`"T1"` → NGN)
  - `resolveVisitorCountry(headers: Headers): Promise<string>` (edge headers → IP lookup → `""`)
  - `priceFor(service: Pick<Service, "price_ngn_kobo" | "price_usd_cents">, currency: Currency): { currency: Currency; minor: number }`
  - `isFreePrice(service: Pick<Service, "price_ngn_kobo" | "price_usd_cents">, currency: Currency): boolean` (0 in charged currency = free)
  - `enabledMethods(priv: PrivateSettings, currency: Currency): Promise<PaymentMethod[]>` (gateway-only: no `bank_transfer`; honors `display_mode`; `both` = patient chooses among keyed gateways)

- [ ] **Step 1: Write failing tests**

```ts
// src/lib/money.test.ts
expect(currencyForCountry("NG")).toBe("NGN");
expect(currencyForCountry("GB")).toBe("USD");
expect(isFreePrice({ price_ngn_kobo: 0, price_usd_cents: 2500 }, "NGN")).toBe(true);
expect(isFreePrice({ price_ngn_kobo: 0, price_usd_cents: 2500 }, "USD")).toBe(false);
// enabledMethods: display_mode paystack_only with both keyed returns ["paystack"] only
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bunx vitest run src/lib/money.test.ts src/lib/geo.test.ts`
Expected: FAIL (functions/columns missing)

- [ ] **Step 3: Implement `money.ts`, `geo.ts` (+ IP fallback), `enabledMethods` without `bank_transfer`**

One line: IP lookup is a server-only `fetch` to the configured geo endpoint with a 1.5s timeout; on any failure return `""` so the default NGN applies; cache per request only, no global cache.

- [ ] **Step 4: Enforce in `saveService` (USD required, both ≥ 0) and `savePayments` (display_mode + no bank_transfer)**

Run: `bunx vitest run src/lib/money.test.ts src/lib/geo.test.ts`
Expected: PASS

- [ ] **Step 5: Run typecheck + lint**

Run: `tsc --noEmit && eslint src/lib/money.ts src/lib/geo.ts src/app/dashboard/actions.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/lib/money.ts src/lib/geo.ts src/app/api/geo/route.ts src/lib/booking/core.ts src/app/dashboard/actions.ts src/lib/money.test.ts src/lib/geo.test.ts
git commit -m "feat: NGN/USD geo pricing, gateway-only with display mode"
```

### Task 3: Patient auth and account area

**Files:**
- Create: `src/lib/patient-auth.ts`, `src/app/account/layout.tsx`, `src/app/account/page.tsx`, `src/app/account/bookings/[id]/page.tsx`, `src/app/(site)/signup/page.tsx`, `src/app/(site)/signup/actions.ts`, `src/components/account/account-client.tsx`
- Modify: `src/lib/auth.ts` (add, do not change `requireAdmin`), `src/app/login/actions.ts` (no behavior change to admin login)
- Test: `src/lib/patient-auth.test.ts`

**Interfaces:**
- Consumes: Supabase Auth, `patient_profiles` + booking RLS from Task 1.
- Produces:
  - `requirePatient(): Promise<{ supabase: SupabaseClient; user: User }>` (redirects to `/signup?next=...` when signed out)
  - `getPatientProfile(userId: string): Promise<PatientProfile | null>`
  - `linkGuestBookingsToUser(args: { email: string; userId: string }): Promise<number>` (only when `auth.users.email_confirmed_at` is set; matches `lower(bookings.patient_email)` with `user_id IS NULL`)
  - `GET /account` lists upcoming/past by `user_id`; detail page shows join link, receipt, reschedule/cancel entry points (wired in Task 4)

- [ ] **Step 1: Write failing tests**

```ts
// linkGuestBookingsToUser links only verified emails; unverified returns 0 and links nothing
// requirePatient redirects signed-out users (assert redirect throws to /signup)
// RLS: patient client selects own bookings, gets 0 rows for another user's booking
```

- [ ] **Step 2: Run to verify fail**

Run: `bunx vitest run src/lib/patient-auth.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `requirePatient`, signup/login/reset pages, `/account` shell, claim-on-confirmation hook**

Signup validates email + password (min 8), creates `patient_profiles` row on first sign-in; claim runs inside `afterConfirmed` path via `linkGuestBookingsToUser` only after verification; one profile per `user_id` enforced by PK.

- [ ] **Step 4: Run tests + typecheck**

Run: `bunx vitest run src/lib/patient-auth.test.ts && tsc --noEmit`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/patient-auth.ts src/app/account src/app/\(site\)/signup src/components/account
git commit -m "feat: patient accounts with verified-email claim"
```

### Task 4: Biodata, reschedule, and cancel rules

**Files:**
- Modify: `src/lib/booking/core.ts` (`bookingInput`, `createBooking`, new `rescheduleBooking`, `cancelBooking`), `src/app/actions/booking.ts` (`submitBooking`, new `rescheduleAction`, `cancelAction`), `src/components/booking/booking-wizard.tsx`
- Test: `src/lib/booking/rules.test.ts`

**Interfaces:**
- Consumes: `requirePatient`, `priceFor`/`isFreePrice` from Task 2, Google event helpers from Task 5 (call via injected callbacks to avoid cycle — Task 4 defines the ports, Task 5 implements them).
- Produces:
  - `bookingInput` adds `age: number (0–120)`, `gender: enum`, `address: min 5 chars`; reason stays optional
  - `rescheduleBooking(args: { bookingId: string; actor: "patient" | "doctor"; newStartIso: string }): Promise<Result>` (patient: only own confirmed booking, ≥5h before start, grid + slot-free; doctor: any upcoming confirmed/link-pending/no-show, any time before start; past/cancelled/refunded → error "re-book")
  - `cancelBooking(args: { bookingId: string; actor: "patient" | "doctor" }): Promise<{ ok: true; refundMinor: number }>` (patient <24h → 20% fee; otherwise 100%; doctor always 100%)
  - `refundDueMinor(booking: Booking, actor: "patient" | "doctor"): number` (pure: `Math.round(amount_minor * (inside24h && actor === "patient" ? 0.8 : 1))`)

- [ ] **Step 1: Write failing tests**

```ts
expect(refundDueMinor(paid100usdInside24h, "patient")).toBe(8000);
expect(refundDueMinor(paid100usdInside24h, "doctor")).toBe(10000);
await expect(rescheduleBooking({ actor: "patient", newStartIso: in4h })).rejects.toThrow(/5 hours/);
await expect(rescheduleBooking({ actor: "doctor", newStartIso: in4h })).resolves.toMatchObject({ ok: true });
```

- [ ] **Step 2: Run to verify fail**

Run: `bunx vitest run src/lib/booking/rules.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement zod input, `refundDueMinor`, `rescheduleBooking`, `cancelBooking`, wizard fields with prefill from profile**

Wizard adds age (number), gender select (Female/Male/Other/Prefer not to say), address (required textarea); when signed in, prefill from `patient_profiles` but still submit per-booking values.

- [ ] **Step 4: Run tests + typecheck**

Run: `bunx vitest run src/lib/booking/rules.test.ts && tsc --noEmit`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/booking/core.ts src/app/actions/booking.ts src/components/booking/booking-wizard.tsx src/lib/booking/rules.test.ts
git commit -m "feat: biodata plus reschedule and cancel rules"
```

### Task 5: Google OAuth + Calendar sync with retry

**Files:**
- Create: `src/lib/google/oauth.ts`, `src/lib/google/calendar.ts`, `src/app/api/auth/google/route.ts`, `src/app/api/auth/google/callback/route.ts`, `src/lib/google/sync.test.ts`
- Modify: `src/lib/booking/core.ts` (`afterConfirmed`, reschedule/cancel hooks call sync ports), `src/components/dashboard/settings-forms.tsx` (Google connect card — UI text only, logic via new actions)
- Test: `src/lib/google/sync.test.ts`

**Interfaces:**
- Consumes: `integration_secrets` (`google_refresh_token`), `PrivateSettings.google_calendar`, reschedule/cancel ports from Task 4.
- Produces:
  - `getGoogleStatus(): Promise<{ connected: boolean; email: string | null; calendarId: string | null }>`
  - `createConsultEvent(b: Booking): Promise<{ eventId: string; meetUrl: string }>` (attendee = patient email, `sendUpdates: "none"`, `conferenceDataVersion: 1`)
  - `updateConsultEvent(b: Booking): Promise<void>` / `deleteConsultEvent(b: Booking): Promise<void>` (missing event → treat as success + log)
  - `queueCalendarRetry(bookingId: string, reason: string): Promise<void>` + `processCalendarRetries(): Promise<number>` (used by cron; sets `calendar_status` pending/synced/failed)

- [ ] **Step 1: Write failing tests (mock fetch to Google)**

```ts
// createConsultEvent sends sendUpdates:none with attendee + conferenceDataVersion:1 and returns meetUrl
// updateConsultEvent on 404 resolves (idempotent) and marks synced
// processCalendarRetries retries pending rows and flips calendar_status to synced on success
```

- [ ] **Step 2: Run to verify fail**

Run: `bunx vitest run src/lib/google/sync.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement OAuth (state via `google_oauth_states`, `calendar.events` scope only), token refresh, event CRUD, retry queue**

After payment confirm: create event, save `meeting_url` + `google_event_id`, set `calendar_status`; on failure: keep booking confirmed, set `pending`, queue retry, email doctor alert; disconnect retains old events, stops new sync.

- [ ] **Step 4: Run tests + typecheck**

Run: `bunx vitest run src/lib/google/sync.test.ts && tsc --noEmit`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/google src/app/api/auth/google src/lib/booking/core.ts
git commit -m "feat: google calendar per-booking meet with retry"
```

### Task 6: Gateway display mode + refunds + confirmation wiring

**Files:**
- Modify: `src/lib/payments/paystack.ts` (add `paystackRefund`), `src/lib/payments/flutterwave.ts` (add `flutterwaveRefund`), `src/lib/booking/core.ts` (`settlePayment`, `afterConfirmed`, refund execution), `src/app/api/webhooks/paystack/route.ts`, `src/app/api/webhooks/flutterwave/route.ts`, `src/app/dashboard/actions.ts` (refund + reschedule/cancel doctor actions)
- Test: `src/lib/payments/refund.test.ts`

**Interfaces:**
- Consumes: `refundDueMinor`, `cancelBooking` (Task 4), `createConsultEvent` (Task 5), `enabledMethods` (Task 2).
- Produces:
  - `paystackRefund(args: { reference: string; amountMinor: number }): Promise<{ ok: boolean; providerRef?: string }>`
  - `flutterwaveRefund(args: { reference: string; amountMinor: number }): Promise<{ ok: boolean; providerRef?: string }>`
  - `executeRefund(booking: Booking, amountMinor: number): Promise<RefundStatus>` (`succeeded` on API ok, `manual` with doctor alert on API fail, `failed` only on validation error)
  - Doctor actions: `doctorReschedule`, `doctorCancel` (full refund), `markManualRefundComplete(bookingId)`; patient actions call the same `executeRefund` path

- [ ] **Step 1: Write failing tests**

```ts
// executeRefund calls provider matching booking.payment_method with 80% amount inside 24h patient-cancel
// webhook settle verifies amount+currency before confirm, then triggers calendar create (mocked)
// double webhook delivery settles once (idempotent on payment_status === "paid")
```

- [ ] **Step 2: Run to verify fail**

Run: `bunx vitest run src/lib/payments/refund.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement refunds, wire `settlePayment` → `afterConfirmed` → calendar create → emails (Task 7 templates)**

Keep amount/currency check; `bank_transfer` references now reject as invalid method.

- [ ] **Step 4: Run tests + typecheck**

Run: `bunx vitest run src/lib/payments/refund.test.ts && tsc --noEmit`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/payments src/lib/booking/core.ts src/app/api/webhooks src/app/dashboard/actions.ts
git commit -m "feat: gateway refunds and confirmation wiring"
```

### Task 7: Emails with .ics + fixed reminders

**Files:**
- Modify: `src/lib/notify/send.ts` (attachments), `src/lib/notify/templates.ts` (confirmation, reschedule, cancellation, refund messages), `src/lib/booking/calendar.ts` (`.ics` builder reuse), `src/app/api/cron/maintenance/route.ts`, `src/app/dashboard/actions.ts` (`saveNotifications` fixed set)
- Test: `src/lib/notify/send.test.ts` (extend), `src/lib/notify/reminders.test.ts`

**Interfaces:**
- Consumes: `Booking`, `SiteSettings`, calendar event data (Task 5), refund amounts (Task 6).
- Produces:
  - `sendEmail(to, subject, html, text, opts?: { attachments?: { filename: string; content: string }[] })`
  - `confirmationMessage`, `rescheduleMessage`, `cancellationMessage` (each returns `{ subject, html, text, ics: string }`)
  - `REMINDER_OFFSETS = [24, 1, 1 / 30]` (24h, 1h, 2min) fixed; `saveNotifications` no longer accepts custom hours (UI shows fixed set)
  - Cron: processes holds expiry + each due reminder once via `reminders_sent` + `processCalendarRetries()` from Task 5

- [ ] **Step 1: Write failing tests**

```ts
// confirmation email payload includes attachments[0].filename === `${reference}.ics`
// reminders fire at 24h, 1h, 2min each exactly once; late-confirmed booking skips already-passed tighter windows per existing skip logic
// cron rejects without Bearer CRON_SECRET
```

- [ ] **Step 2: Run to verify fail**

Run: `bunx vitest run src/lib/notify`
Expected: FAIL

- [ ] **Step 3: Implement Resend attachments, message templates (join link + booking/account link, no Google-duplicate copy), cron every-minute logic**

Keep "log, never throw" for mail; patient `.ics` built from booking + meet URL (reuse `calendar.ics` route builder).

- [ ] **Step 4: Run tests + typecheck**

Run: `bunx vitest run src/lib/notify && tsc --noEmit`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/notify src/lib/booking/calendar.ts src/app/api/cron/maintenance/route.ts src/app/dashboard/actions.ts
git commit -m "feat: calendar-invite emails and fixed reminders"
```

### Task 8: Doctor dashboard surfaces

**Files:**
- Modify: `src/components/dashboard/service-manager.tsx`, `src/components/dashboard/settings-forms.tsx` (`PaymentsForm` display mode, Google card, fixed reminders copy), `src/app/dashboard/bookings/[id]/page.tsx`, `src/app/dashboard/bookings/page.tsx`, `src/components/dashboard/booking-actions.tsx`
- Test: manual UI pass + `tsc --noEmit` (no new unit tests; covered by Tasks 2/4/6)

**Interfaces:**
- Consumes: all Tasks 1–7.
- Produces: Services copy "Outside Nigeria (USD)" with both prices required; Payments card with gateway toggles + display-mode radio + USD-live checklist; booking detail with Join link, Google event link, `calendar_status` badge, refund state + mark-manual-refund button, doctor reschedule/cancel entry points.

- [ ] **Step 1: Update `service-manager.tsx` (USD required, per-currency free hint, Outside-Nigeria copy)**

Run: `tsc --noEmit`
Expected: PASS

- [ ] **Step 2: Update `settings-forms.tsx` (`PaymentsForm` display mode, Google connect card, fixed-reminder copy)**

Run: `tsc --noEmit`
Expected: PASS

- [ ] **Step 3: Update booking detail + list + `booking-actions.tsx` (join/event links, calendar + refund states, doctor reschedule/cancel)**

Run: `bun run test && tsc --noEmit && eslint src/components/dashboard src/app/dashboard`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add src/components/dashboard src/app/dashboard
git commit -m "feat: dashboard pricing, gateways, meet and refund surfaces"
```
