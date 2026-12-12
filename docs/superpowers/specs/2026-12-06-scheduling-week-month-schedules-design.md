---
title: Week-long and month-long schedules with day override
date: 2026-12-06
status: draft for approval
---

# Week-long & month-long schedules — design

Builds on `2026-11-30-scheduling-calendar-design.md`. That change shipped a month
calendar, per-date hours, and a recurring weekly template. This adds two new
schedule layers and makes precedence explicit. No patient-facing redesign; no
change to booking, payments, reminders, or double-booking.

## Intent and why

Today the dashboard has exactly two layers:

- a **recurring weekly template** (`availability_rules`: weekday + window, repeats every week), and
- a **day-specific schedule** (`availability_exceptions`: one date, closed or one-or-more windows),

and a day-specific schedule already overrides the weekly template for that date.
What's missing is the ability to set hours for a **whole week** or a **whole
month** as a distinct unit, without hand-editing every date, while still letting a
single day carve out its own hours. You want to block out a busy week, set a
different roster for a specific month, and still override any individual day.

**Requirement.** Add **week-long** and **month-long** schedules; keep/ensure
per-day scheduling from the calendar; precedence is:

> **day-specific > week-long > month-long > recurring weekly template**

(A more specific scope wins for any day it covers. Week beats month because it is
narrower. A recurring weekly template remains the base when no other layer has an
entry for a day.)

## Current state (grounded in code)

- `availability_rules` (`src/lib/db/schema.ts`): weekday 1=Mon…7=Sun, `start_time`/`end_time`, quarter-hour `CHECK`, `end > start`. No `org`/owner column (single-admin app). Replaced atomically with a Postgres advisory lock in `saveWeeklyHours` (`src/app/dashboard/actions.ts`).
- `availability_exceptions` (`schema.ts`): `on_date`, `is_closed`, nullable `start_time`/`end_time`, `note`; one row per window; `CHECK is_closed or (start<end, both set)`, quarter-hour; indexed on `on_date`. Day hours saved atomically by `public.set_date_hours(date, boolean, jsonb, text)` (`drizzle/0001_database_functions.sql`) with a per-date advisory lock; `saveDateHours` enforces ≤8 windows, non-overlap, not-past. `addException` can add rows; `deleteException` removes one.
- **Resolution** in `computeSlots` (`src/lib/booking/slots.ts`): per day, if any exception row exists for the date → closed-wins / merge windows, **else** recurring rules for that weekday. Slots step 15 min; `durationMinutes` multiple of 15; busy bookings (LIVE_STATUSES) excluded with `buffer_minutes`; `min_notice_hours`, `max_advance_days`, site timezone (Luxon). `availableSlots` (`src/lib/booking/core.ts`) loads rules + exceptions (filtered to `[from,to]`) + busy and re-derives slots server-side; `createBooking` re-checks the chosen slot is still offered. No-double-booking is a DB GiST exclusion on `bookings`.
- **Same resolution duplicated** in `buildDaySummaries` (`src/lib/booking/calendar.ts`) for the dashboard calendar + home `todayStatus`. (Today there is no third copy; the new layers must not add one.)
- **UI** (`src/app/dashboard/schedule/page.tsx`, `schedule-calendar.tsx`, `schedule-editor.tsx`): month calendar; per-day timeline + per-date editor + see bookings; "Weekly hours"; "Time off and special hours". Past days view-only. 15-min `step=900` inputs + server `isGridHHMM`/`validateWindows`. Home uses `buildDaySummaries` for today.
- **Migrations:** checked-in Drizzle `drizzle/NNNN_*.sql`, applied at startup by `scripts/initialize.ts`; `npm run db:generate`. Current top is `0005_keyword_research_cache.sql`. `set_date_hours` revoked from PUBLIC.
- **Next.js:** per `AGENTS.md`, read `node_modules/next/dist/docs/` before writing code; breaking changes vs training data. (Drizzle ORM, not Supabase, in this stack; earlier spec's "Supabase" line is stale.)

## Goals

1. **Week-long schedule**: create/edit/delete a schedule for a **specific calendar week** (Mon–Sun) with per-day hours; applies only to those 7 dates.
2. **Month-long schedule**: create/edit/delete a schedule for a **specific calendar month** with per-day hours; applies only to those dates.
3. **Per-day schedule** for an exact date from calendar day selection (exists; keep) and from the day layer.
4. **Precedence** day-specific > week-long > month-long > recurring weekly, applied identically for the dashboard view and patient availability.
5. **Per-day inside a range** ("shape (a)"): a week/month schedule can set windows or closed per individual date; not uniform-only. (Uniform "same hours every day" is a UI shortcut, not a storage mode.)
6. **Show provenance**: a day shows which layer currently applies ("recurring weekly", "week schedule", "month schedule", "this-day") and what a saved day will override.
7. Keep everything on the **15-minute grid**, site timezone wall-clock, no double-booking, quarter-hour, `end > start`, per-day non-overlap, ≤8 windows/day; **past days view-only**; single-admin; additive schema; existing `availability_rules`/`availability_exceptions` data and behavior keep working when no blocks exist.

## Non-goals

- Changing recurring-weekly semantics (it stays the lowest-precedence base).
- **Recurring** week/month blocks (a block applies to its fixed dates once; not "every week/month"). (See Open question Q3.)
- Drag-to-paint, waitlist, auto-rescheduling, time-zone-per-schedule.
- Patient-facing calendar redesign; any change to slot math (15-min, buffer, notice, advance), payments, notifications, Google-Calendar sync, consultation notes.
- Editing bookings from scheduling layers (bookings still shown read-only; blocked time still blocks slots).

## Anti-goals

- A day-specific schedule that does **not** override a covering week/month schedule (the headline requirement).
- Two covering blocks in the same scope for one day producing ambiguous output (prevent overlap; deterministic tiebreak).
- Resolution logic duplicated in more places than today (`slots.ts` + `calendar.ts`); extract one shared `resolveDayWindows`.
- Silently breaking existing day-specific or recurring-weekly behavior; breaking patient `availableSlots`.
- Off-grid times, overlapping windows in a day, `end <= start`, closed + windows on the same day, >8 windows/day.
- Treating an unset day as open, or leaking admin-only labels to patients.

## Constraints

- **Stack:** Next.js 16, React 19, TypeScript, Luxon, Drizzle ORM, PostgreSQL; read `node_modules/next/dist/docs/` per `AGENTS.md`. Single administrator.
- **Reuse** `availability_rules`, `availability_exceptions`, `bookings` (+ no-double-booking); `set_date_hours`; advisory-lock patterns; `hhmm`/`isGridHHMM`/`validateWindows`; `ActionResult`; `requireAdmin`; quarter-hour; ≤8 windows/day.
- **Timezone:** wall-clock in `site_settings.timezone`; `start_date`/`end_date`/`on_date` are **site-local calendar dates**, no per-block tz. Bookings UTC.
- **Precedence is app-level**, not a DB constraint; DB enforces shape (grid, order, ranges, no-overlap inside a day, cascade).
- **Past days view-only** in UI; server validation unchanged.
- **Additive migration**; no destructive changes; existing rows unaffected.
- Keep `buffer_minutes`, `min_notice_hours`, `max_advance_days`, `LIVE_STATUSES`, `maxAdvanceDays`, service durations as-is.

## Approaches considered

### Approach 1 — Layered schedule-blocks tables (PICKED)
New `schedule_blocks` + per-day child rows; leave `availability_rules`/`availability_exceptions` untouched; one shared resolver picks highest-precedence layer per day. Additive migration; clean provenance; no regression to existing data or patient booking.
- *Trades off:* new concept + tables + editors vs simplest storage; precedence handled once in `resolveDayWindows`.

### Approach 2 — Extend `availability_exceptions` with provenance + range
One table; precedence by source rank. Fewer tables; but messier queries, migration risk on the hot booking path, muddied `set_date_hours`. Rejected.

### Approach 3 — Materialize range schedules as generated day entries
Week/month editor writes individual per-day overrides under the hood; no new precedence layer. But then day-specific can't cleanly override a generated week/month entry without provenance — which collapses back into Approach 1/2. Rejected.

### Shape (a) per-day-inside-range (PICKED) vs (b) uniform-range
(a) lets a week/month set hours/closed per day. (b) simpler but can't express e.g. weekend-closed inside; rejected. Uniform "apply to all days" offered as a UI convenience.

### What's inside a covering block for an unset day — FALL-THROUGH (picked) vs closed
A covering week/month block only overrides days it **explicitly** lists; an unset day inside the range **falls through** to the next lower layer (month → recurring weekly → closed). To close a day inside a block, add an explicit `is_closed` row. Confirmed by you.

## Data model (Approach 1)

Additive; mirror existing style. `schedule_blocks` + `schedule_block_days` + `schedule_block_windows`. (See **Open question Q1** for a JSONB-on-day alternative.)

```sql
CREATE TABLE schedule_blocks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope       text NOT NULL CHECK (scope IN ('week','month')),
  start_date  date NOT NULL,                 -- inclusive, site-local
  end_date    date NOT NULL,                 -- inclusive
  label       text,                          -- admin-only, <=160
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  -- week: Mon..Sun (7 days); month: calendar month bounds
  CHECK (scope <> 'week'  OR end_date = start_date + 6),
  CHECK (scope <> 'month' OR (start_date = date_trunc('month', start_date)::date
                              AND end_date   = (date_trunc('month', start_date) + interval '1 month' - interval '1 day')::date))
);
CREATE INDEX schedule_blocks_range_idx ON schedule_blocks (scope, start_date, end_date);

CREATE TABLE schedule_block_days (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  block_id    uuid NOT NULL REFERENCES schedule_blocks(id) ON DELETE CASCADE,
  on_date     date NOT NULL,                 -- actual date within block
  is_closed   boolean NOT NULL DEFAULT false,
  note        text,                          -- admin-only
  UNIQUE (block_id, on_date),
  CHECK (on_date BETWEEN ... )               -- within parent range; enforce in app + trigger/fn (see Q2)
);
CREATE INDEX schedule_block_days_date_idx ON schedule_block_days (on_date);

CREATE TABLE schedule_block_windows (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  block_day_id uuid NOT NULL REFERENCES schedule_block_days(id) ON DELETE CASCADE,
  start_time   time NOT NULL,
  end_time     time NOT NULL,
  CHECK (end_time > start_time),
  CHECK (extract(minute from start_time) IN (0,15,30,45) AND extract(second from start_time)=0
     AND extract(minute from end_time)   IN (0,15,30,45) AND extract(second from end_time)=0)
);
```

- **Week** block: `start_date` = Monday, `end_date` = Sunday (start+6). **Month** block: `start_date` = 1st, `end_date` = last day. Week start = ISO Monday (matches calendar + `weekday 1=Mon`).
- **`schedule_block_days.on_date`** = a real date inside the parent range; one row per set day; `is_closed` or windows. **Unlisted day inside a covering block is NOT shadowed — it falls through** to a lower layer; add an explicit `is_closed` row to close it (see Semantics).
- **No overlapping blocks in same scope** (app-level reject + DB exclusion if convenient; Q2). Weeks/months naturally non-overlapping; duplicate same range rejected.
- Drizzle tables added to `src/lib/db/schema.ts`; migration `drizzle/0006_schedule_blocks.sql` via `npm run db:generate`, hand-verified; `set_date_hours` unchanged; optional `public.save_schedule_block(...)` SQL fn (mirroring `set_date_hours`) OR a Drizzle transaction + advisory lock (`pg_advisory_xact_lock`) — **builder decides**; current day-level uses a SQL fn, current weekly uses app transaction.

## Resolution semantics (single shared `resolveDayWindows`)

Pure function `resolveDayWindows(date, { rules, exceptions, blocks }) -> { windows: {start_time,end_time}[], source }`, `windows.length===0 => closed`. `date` = site-local `yyyy-MM-dd`; `weekday` from Luxon. **Windows on a day are merged + sorted; overlaps impossible by validation; `end<=start` rejected.** Order:

Order — first scope that **has an entry** for `date` wins; a covering block with no entry for `date` does **not** shadow lower layers (fall-through):
1. **Day-specific** `availability_exceptions` rows for `date`:
   - any `is_closed` → closed; else merge those rows' windows; **do not fall through.** `source='day'`.
   - (Preserves today's "any exception ⇒ replaces weekly" behavior, now overriding week/month too.)
2. **Week-long** block `scope='week'` covering `date` (`start_date <= date <= end_date`):
   - if a `schedule_block_days` row exists for `(block, date)`: `is_closed` → closed, else those windows; `source='week'`. 
   - if **no row** in any covering week block for `date`: **fall through** to month; a covering week block without an entry does not close/shadow.
3. **Month-long** block `scope='month'` covering `date`: same rule; `source='month'`; no entry → fall through.
4. **Recurring weekly** `availability_rules` for `weekday`: those windows; `source='weekly'`. (empty ⇒ closed)
5. else closed (`source='none'`).

**Tiebreak** (Q3): if two same-scope blocks cover a date (shouldn't happen if overlap rejected): prefer the **narrower range**, then **most recently created**, then **higher id**. Deterministic; documented. **If a day-specific entry exists it always wins regardless.**

**Week vs month ordering:** a week-block entry beats a month-block entry (narrower wins); a covering week block with no entry for the day falls through to month.

**`computeSlots`, `buildDaySummaries`, `availableSlots` all call `resolveDayWindows`.** `availableSlots` additionally loads blocks overlapping `[from,to]` (+ their days/windows) so patient availability matches dashboard. `DaySummary` gains `source`. Nothing else in slot math changes (15-min, buffer, busy, notice, advance, tz). Past-day logic unchanged.

## Actions (server, `requireAdmin`, `ActionResult`, `firstIssue`)

- `saveScheduleBlock({ id?, scope, start_date, end_date, label?, days })` — validate scope + range correctness (week Mon–Sun / month 1st–last / `end>=start`); validate `days` (on_date inside range; per-day ≤8 windows; quarter-hour; `end>start`; per-day non-overlap; `is_closed` ⇒ no windows; reject closed+windows same day; nothing past — see Q5); reject overlapping same-scope block; **transaction + advisory lock; replace days/windows atomically**; revalidate `/dashboard/schedule`. `id` ⇒ update (replace range + days). 
- `deleteScheduleBlock(id)` — delete; cascade days/windows; revalidate.
- Existing `saveWeeklyHours`, `saveDateHours`, `addException`, `deleteException` **unchanged** (day layer still top; `set_date_hours` untouched).
- **Provenance passthrough** for UI (`source` from resolver). 

## UI (Schedule page + calendar; reuse existing components/styles)

- **Calendar day** (existing `DayDetail`): still shows bookings timeline + per-date editor; **add source label** ("Applies now: recurring weekly / week schedule … / month schedule … / this-day") and note that saving a day **overrides** week/month/recurring for that date. Past view-only. **Creating a per-day schedule stays a one-click action on the selected day** ("apart from seeing bookings…"). 
- **Week-long section**: pick a week (Mon date input; show Mon–Sun); per-day editor (windows + closed + note) for 7 days; optional "copy recurring weekly into this week", "apply same hours to all 7"; create/edit/delete; list upcoming week blocks. Save atomically.
- **Month-long section**: pick a calendar month (month input); per-day editor for all dates in month; optional "apply weekday pattern to whole month" / per-weekday defaults; create/edit/delete; list upcoming month blocks. Save atomically. 
- Keep **Weekly hours** (recurring base) + **Time off / special hours** (day layer) sections. Order: Calendar → Week schedule → Month schedule → Weekly hours → Time off/special. Empty states + toasts + pending; accessible labels; mobile-safe; `sonner`.
- **Patient booking unchanged**; availability now reflects all layers. 

## Migration

`drizzle/0006_schedule_blocks.sql` (after `0005`). Additive `CREATE TABLE` + indexes + `CHECK`s; no backfill; existing behavior preserved when no blocks. `updated_at` trigger consistent with existing `updatedAt()` helper. Run `npm run db:generate`, hand-check, `npm run db:initialize`. No change to `set_date_hours`.

## Validation & safety

- Reuse `hhmm`, `isGridHHMM`, `validateWindow(s)`, 15-min DB checks, `end>start`, per-day non-overlap, ≤8 windows/day, `note<=160`. 
- Range correctness; `on_date` inside range; no same-scope overlap; **day layer always overrides**; no patient leakage of `label`/`note`; `requireAdmin`. 
- Server re-derivation of slots on booking still authoritative; no-double-booking untouched. 
- Past days view-only in UI.

## Decisions made with you

- **Approach 1** (layered schedule-blocks tables) + **shape (a) per-day-inside-range**.
- **Precedence day-specific > week-long > month-long > recurring weekly.** (Confirmed: `day > week > month > recurring weekly`.)
- **Unset day inside a covering week/month block falls through** to lower layers; only explicit per-day entries (hours or `is_closed`) at a higher scope shadow lower ones. (Confirmed: `fall-through`.)
- Week = calendar **Mon–Sun**; month = calendar month; **non-overlapping** within scope; week starts Monday.
- Keep recurring weekly + day-specific as-is; additive.
- Quarter-hour grid; site tz; ≤8 windows/day; closed = no windows; past view-only.

## Semantics

- **Unset day inside a covering block = fall-through.** A week/month block overrides only days it explicitly lists; an unset day inside its range falls to a lower layer (month → recurring weekly → closed). Explicit `is_closed` closes a day. **Confirmed by you.** 
- **Uniform-range is a UI convenience**, not storage.
- **Day layer = existing `availability_exceptions`,** always highest precedence.

## Builder check (reviewer pass)

A fresh reviewer read this doc and asked one question: **unset day inside a covering block — closed vs fall-through?** (Whether a covering week/month block with no `schedule_block_days` row shadows lower layers.) **You answered: fall-through.** Recorded above; `resolveDayWindows` + tests updated. Nothing else important left.

## What's left to the builder

- Exact `set...` SQL fn vs Drizzle transaction; lock key; `updated_at` handling; generated Drizzle types.
- `resolveDayWindows` signature & how blocks are fetched/limited per query; sorting/dedupe details.
- UI component structure, copy, empty states; whether month block editor shows per-day grid vs weekday-pattern + per-day overrides; "apply to all" shortcuts.
- Whether to prevent creating blocks entirely in the past; any "clear schedule" affordance; provenance display details.
- Migration numbering; `CHECK` on `schedule_block_days.on_date` (DB-level vs app + fn); whether to also add no-overlap exclusion constraint.
- Test list (resolution precedence incl. day>week>month>weekly; unset-inside-block=fall-through; explicit closed; multi-window; overlap rejection; past-day; patient `availableSlots` parity; migration on legacy data).

## Verification (for the plan stage)

Read `node_modules/next/dist/docs/` per `AGENTS.md`. `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`. New unit tests for `resolveDayWindows` precedence + validation; extend `grid-guard.test.ts`-style action atomicity; ensure `slots.test.ts`/`calendar` tests still pass; patient `availableSlots` parity; migration applies to legacy DB.
