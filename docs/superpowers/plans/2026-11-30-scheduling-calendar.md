# Scheduling Calendar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace free-form hours with a 15-minute-grid month calendar where open spans and bookings are visible at a glance.

**Architecture:** A shared grid helper becomes the single referee. Server actions reject off-grid times, slot computation steps fixed at 15 minutes, and the Schedule page becomes a month calendar backed by existing `availability_rules`, `availability_exceptions`, and `bookings` tables plus one new date-hours action.

**Tech Stack:** Next.js 16.4.2 App Router, React 19.3.0, Luxon, Supabase Postgres, Zod, Vitest, TypeScript.

**Spec:** `docs/superpowers/specs/2026-11-30-scheduling-calendar-design.md`

## Global Constraints

- Read the relevant version-pinned Next.js guide in `node_modules/next/dist/docs/` before writing framework code.
- Keep existing data: `availability_rules`, `availability_exceptions`, `bookings` with the no-double-booking exclusion.
- Site timezone rules everything: hours are wall-clock in site timezone, bookings stored in UTC.
- Lock everything to 15 minutes: hours, rescheduling, consultation lengths, patient start times. Remove the custom start-every setting.
- Consultation `duration_minutes` must be a multiple of 15.
- Date edits affect that date only via exceptions; the weekly template is edited separately below the calendar.
- Past days are view-only; only today and future dates are editable.
- The calendar shows patient-visible free time (windows minus live bookings, buffer, notice, horizon), not raw hours-minus-bookings.
- Execute in an isolated worktree created through `superpowers:using-git-worktrees`; do not include pre-existing unrelated working-tree changes.
- Every commit ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Review Focus

- `16:47`, `12:20`, `09:07` typed into any time field must be rejected with a quarter-hour message, never rounded silently; pinned by Task 1 grid tests.
- Two windows on one day that overlap (`10:00-12:30` plus `12:15-13:00`) must be rejected; pinned by Task 2 window tests.
- An end time at or before its start (`19:30-16:45`, `17:00-17:00`) must be rejected; pinned by Task 2 window tests.
- A legacy off-grid rule or sub-15-minute service already in the database must remain readable and must not crash the calendar; pinned by Task 4 calendar tests.
- UTC versus wall-clock confusion (a booking at `16:45` Lagos rendered as `15:45` UTC) must not shift cells or timeline rows to the wrong day; pinned by Task 4 calendar tests.

---

## File Structure

### Create

- `src/lib/booking/grid.ts` — `QUARTER_STEPS`, `isGridHHMM`, `isGridZoned`, `validateWindow`, `validateWindows`.
- `src/lib/booking/grid.test.ts` — grid unit tests.
- `supabase/migrations/20261201000001_quarter_hour_grid.sql` — grid CHECK constraints plus `slot_interval_minutes` backfill to 15.
- `src/lib/booking/calendar.ts` — `DaySummary`, `buildDaySummaries`, `todayStatus`.
- `src/lib/booking/calendar.test.ts` — calendar builder tests.
- `src/components/dashboard/schedule-calendar.tsx` — month calendar plus expanded day timeline plus date-hours editor.

### Modify

- `src/app/dashboard/actions.ts` — grid validation in `saveWeeklyHours`, `addException`, `saveService`, `saveBookingRules`, `rescheduleBooking`; add `saveDateHours`.
- `src/components/dashboard/schedule-editor.tsx` — `step="900"` on time inputs, client grid hint, date editor support.
- `src/components/dashboard/settings-forms.tsx` — remove start-times-every field, force durations to multiples of 15.
- `src/lib/booking/slots.ts` — fixed 15-minute stepping.
- `src/lib/booking/slots.test.ts` — updated expectations plus grid tests.
- `src/lib/booking/core.ts` — `availableSlots` always uses 15; `createBooking` rejects off-grid starts.
- `src/app/dashboard/schedule/page.tsx` — month data fetch plus calendar plus weekly template.
- `src/app/dashboard/page.tsx` — today timeline or schedule reminder.

---

### Task 1: Quarter-hour grid foundation and database constraints

**Files:**
- Create: `src/lib/booking/grid.ts`
- Test: `src/lib/booking/grid.test.ts`
- Create: `supabase/migrations/20261201000001_quarter_hour_grid.sql`

**Interfaces:**
- Consumes: Zod already installed, Luxon `DateTime`.
- Produces: `QUARTER_STEPS = [0, 15, 30, 45]`, `isGridHHMM(v: string): boolean`, `isGridZoned(iso: string, zone: string): boolean`, `validateWindow(start: string, end: string): string | null`, `validateWindows(windows: { start_time: string; end_time: string }[]): string | null`.

- [ ] **Step 1: Write the failing grid tests**

In `src/lib/booking/grid.test.ts` assert exactly:

```ts
expect(isGridHHMM("16:45")).toBe(true);
expect(isGridHHMM("12:30")).toBe(true);
expect(isGridHHMM("09:00")).toBe(true);
expect(isGridHHMM("16:47")).toBe(false);
expect(isGridHHMM("12:20")).toBe(false);
expect(isGridHHMM("9:00")).toBe(false);
expect(validateWindow("16:45", "19:30")).toBeNull();
expect(validateWindow("16:47", "19:30")).toMatch(/quarter-hour/);
expect(validateWindow("19:30", "16:45")).toMatch(/after/);
expect(validateWindows([{ start_time: "10:00", end_time: "12:30" }, { start_time: "16:15", end_time: "20:00" }])).toBeNull();
expect(validateWindows([{ start_time: "10:00", end_time: "12:30" }, { start_time: "12:15", end_time: "13:00" }])).toMatch(/overlap/);
```

Also assert `isGridZoned("2026-12-02T16:45:00+01:00", "Africa/Lagos")` is true and `isGridZoned("2026-12-02T16:47:00+01:00", "Africa/Lagos")` is false.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- src/lib/booking/grid.test.ts`
Expected: FAIL because `grid.ts` does not exist.

- [ ] **Step 3: Implement `grid.ts`**

`isGridHHMM` requires `/^([01]\d|2[0-3]):(00|15|30|45)$/`. `isGridZoned` parses with Luxon, sets `zone`, checks minute in `QUARTER_STEPS` and second plus millisecond are zero. `validateWindow` returns `"Use quarter-hour times like 16:45."` for off-grid input, `"Each period must end after it starts."` when end is at or before start, else null. `validateWindows` sorts by start, checks each window, then overlap (`next.start < prev.end` yields `"Periods on the same day cannot overlap."`).

- [ ] **Step 4: Write the migration**

Create `supabase/migrations/20261201000001_quarter_hour_grid.sql` with:

```sql
update public.private_settings set slot_interval_minutes = 15 where id = 1;
alter table public.private_settings drop constraint if exists private_settings_slot_interval_minutes_check;
alter table public.private_settings add constraint private_settings_slot_interval_fixed check (slot_interval_minutes = 15);
alter table public.services drop constraint if exists services_duration_minutes_check;
alter table public.services add constraint services_duration_quarter_hour check (duration_minutes between 15 and 480 and duration_minutes % 15 = 0);
alter table public.availability_rules add constraint availability_rules_quarter_hour check (extract(minute from start_time) in (0,15,30,45) and extract(minute from end_time) in (0,15,30,45) and extract(second from start_time) = 0 and extract(second from end_time) = 0);
alter table public.availability_exceptions add constraint availability_exceptions_quarter_hour check (start_time is null or (extract(minute from start_time) in (0,15,30,45) and extract(minute from end_time) in (0,15,30,45)));
```

- [ ] **Step 5: Run the grid tests and verify they pass**

Run: `npm test -- src/lib/booking/grid.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/booking/grid.ts src/lib/booking/grid.test.ts supabase/migrations/20261201000001_quarter_hour_grid.sql
git commit -m "feat: add quarter-hour grid helper and constraints" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: Enforce the grid in availability actions

**Files:**
- Modify: `src/app/dashboard/actions.ts`
- Modify: `src/components/dashboard/schedule-editor.tsx`

**Interfaces:**
- Consumes: `isGridHHMM`, `validateWindows` from Task 1.
- Produces: `saveDateHours(raw: unknown): Promise<ActionResult>` where raw is `{ on_date: yyyy-MM-dd; is_closed: boolean; windows: { start_time: string; end_time: string }[] }`; existing `saveWeeklyHours`, `addException`, `rescheduleBooking` reject off-grid input.

- [ ] **Step 1: Extend grid tests for the date-hours shape**

Add to `src/lib/booking/grid.test.ts`:

```ts
expect(validateWindows([])).toBeNull();
expect(validateWindows([{ start_time: "18:00", end_time: "18:00" }])).toMatch(/after/);
expect(validateWindows([{ start_time: "10:00", end_time: "12:30" }, { start_time: "12:30", end_time: "13:00" }])).toBeNull();
```

Touching boundaries (`12:30` end, `12:30` start) are allowed; only strict overlap fails.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- src/lib/booking/grid.test.ts`
Expected: FAIL on the new assertions until `validateWindows` treats touching boundaries as valid.

- [ ] **Step 3: Fix `validateWindows` and wire actions**

Ensure overlap uses strict `<`, not `<=`. In `src/app/dashboard/actions.ts`: `saveWeeklyHours` calls `validateWindows` after the existing shape parse and returns its message on failure. `addException` rejects off-grid `start_time`/`end_time` with `"Use quarter-hour times like 16:45."`. `rescheduleBooking` rejects off-grid `time` the same way before parsing the DateTime. Implement `saveDateHours`: validate date format, reject past dates with `"That date has passed."`, validate windows via `validateWindows` (empty allowed only when `is_closed` is true), delete existing `availability_exceptions` rows for `on_date`, then insert one row per window (or a single `is_closed` row). Past-date check uses site timezone day comparison.

- [ ] **Step 4: Update the editor inputs**

In `src/components/dashboard/schedule-editor.tsx` add `step={900}` to every `type="time"` input for weekly hours and exceptions, and surface the server `"quarter-hour"` error via the existing toast path. No new component yet; the calendar editor in Task 4 reuses `saveDateHours`.

- [ ] **Step 5: Run tests and typecheck**

Run: `npm test -- src/lib/booking/grid.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/booking/grid.ts src/lib/booking/grid.test.ts src/app/dashboard/actions.ts src/components/dashboard/schedule-editor.tsx
git commit -m "feat: enforce quarter-hour grid in availability actions" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: Lock durations, slot stepping, and booking creation to 15 minutes

**Files:**
- Modify: `src/lib/booking/slots.ts`
- Modify: `src/lib/booking/slots.test.ts`
- Modify: `src/lib/booking/core.ts`
- Modify: `src/app/dashboard/actions.ts`
- Modify: `src/components/dashboard/settings-forms.tsx`

**Interfaces:**
- Consumes: `isGridZoned` from Task 1, `LIVE_STATUSES` already in `core.ts`.
- Produces: `computeSlots` steps fixed at 15 regardless of caller input; `saveService` requires multiples of 15; `saveBookingRules` ignores submitted interval and stores 15; `createBooking` rejects off-grid starts with `{ ok: false, error, field: "start" }`.

- [ ] **Step 1: Update slot tests to the fixed grid**

In `src/lib/booking/slots.test.ts` change base `intervalMinutes` to `15`, keep existing expectations, and add:

```ts
const evening = computeSlots({ ...base, rules: [{ weekday: 2, start_time: "16:45", end_time: "19:30" }], durationMinutes: 30, intervalMinutes: 60, from: "2026-12-01", to: "2026-12-01" });
expect(times(evening, "2026-12-01")[0]).toBe("16:45");
expect(times(evening, "2026-12-01")).toContain("17:15");
```

A caller passing `60` must still get 15-minute-spaced starts.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- src/lib/booking/slots.test.ts`
Expected: FAIL because `computeSlots` still honors `intervalMinutes`.

- [ ] **Step 3: Fix stepping and creation**

In `slots.ts` replace the stepping increment with a constant `15` (keep the `intervalMinutes` field accepted but ignored for compatibility). In `core.ts` `availableSlots` passes `intervalMinutes: 15`; in `createBooking` after computing `startLocal`, reject with the taken-slot message and `field: "start"` when `!isGridZoned(input.start, site.timezone)`. In `actions.ts` `saveService` adds `.multipleOf(15)` style refinement with message `"Consultation length must be in 15-minute steps."`; `saveBookingRules` drops the interval from its schema and writes `slot_interval_minutes: 15`. In `settings-forms.tsx` remove the start-times-every number field and add hint text `"Start times step every 15 minutes."` plus duration hint `"Length in minutes, in 15-minute steps."`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- src/lib/booking/slots.test.ts src/lib/booking/grid.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/booking/slots.ts src/lib/booking/slots.test.ts src/lib/booking/core.ts src/app/dashboard/actions.ts src/components/dashboard/settings-forms.tsx
git commit -m "feat: lock slot stepping and durations to 15 minutes" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: Month calendar with expandable days and inline hours editing

**Files:**
- Create: `src/lib/booking/calendar.ts`
- Test: `src/lib/booking/calendar.test.ts`
- Create: `src/components/dashboard/schedule-calendar.tsx`
- Modify: `src/app/dashboard/schedule/page.tsx`

**Interfaces:**
- Consumes: `computeSlots`, `isGridZoned`, `saveDateHours`, `Booking` type, Luxon.
- Produces: `interface DaySummary { date: string; windows: { start_time: string; end_time: string }[]; bookings: Booking[]; freeStarts: string[]; isPast: boolean }`, `buildDaySummaries(args: { month: string; tz: string; rules: Rule[]; exceptions: Exception[]; bookings: Booking[]; now: DateTime; serviceMinutes: number }): DaySummary[]`, `ScheduleCalendar({ days, tz, monthLabel }: { days: DaySummary[]; tz: string; monthLabel: string })`.

- [ ] **Step 1: Write failing calendar builder tests**

In `src/lib/booking/calendar.test.ts` cover: a date with an exception showing two windows `10:00-12:30` and `16:15-20:00` instead of the weekly rule; a closed exception producing zero windows; a live booking inside a window appearing in `bookings` and its start disappearing from `freeStarts`; a legacy off-grid rule (`09:07-17:00`) being skipped without throwing; a booking stored in UTC appearing on the correct site-timezone date.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- src/lib/booking/calendar.test.ts`
Expected: FAIL because `calendar.ts` does not exist.

- [ ] **Step 3: Implement `buildDaySummaries`**

Enumerate every date in `month` (`yyyy-MM`). Resolve windows per date: exceptions for that date replace weekly rules (multiple rows allowed; closed rows yield none). Skip windows failing `validateWindow` so legacy rows render as closed rather than crashing. Fetch-free design: the function takes already-fetched rows. Compute `freeStarts` by calling `computeSlots` per date with `durationMinutes: serviceMinutes` (use the shortest active service, default 15) and `intervalMinutes: 15`. Mark `isPast` by comparing the date to today in `tz`. Sort bookings by `start_at`.

- [ ] **Step 4: Build the calendar page and component**

Rewrite `src/app/dashboard/schedule/page.tsx` to accept `?m=yyyy-MM` (default current month), fetch rules, that month's exceptions, and live-status bookings overlapping the month, then call `buildDaySummaries` and render `<ScheduleCalendar>` plus the existing weekly template below. `ScheduleCalendar` renders a month grid; each cell shows `10:00–12:30, 16:15–20:00` (or `Closed`), `N booked · M free`; clicking expands an inline timeline with open blocks, booked rows (patient, length, status badge), free gaps, and — for today/future — an inline editor calling `saveDateHours` with `step={900}` inputs and multi-window add/remove. Past days render view-only with no editor.

- [ ] **Step 5: Run tests and typecheck**

Run: `npm test -- src/lib/booking/calendar.test.ts src/lib/booking/grid.test.ts src/lib/booking/slots.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/booking/calendar.ts src/lib/booking/calendar.test.ts src/components/dashboard/schedule-calendar.tsx src/app/dashboard/schedule/page.tsx
git commit -m "feat: add schedule month calendar with day detail" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: Dashboard home today view and schedule reminder

**Files:**
- Modify: `src/app/dashboard/page.tsx`
- Modify: `src/lib/booking/calendar.ts`
- Modify: `src/lib/booking/calendar.test.ts`

**Interfaces:**
- Consumes: `DaySummary` from Task 4, `fmtTime`, existing booking queries.
- Produces: `todayStatus(day: DaySummary | undefined): { state: "booked" | "open" | "unscheduled"; bookings: Booking[] }` plus a home `Today` card.

- [ ] **Step 1: Write the failing today-status tests**

Add to `calendar.test.ts`:

```ts
expect(todayStatus(undefined).state).toBe("unscheduled");
expect(todayStatus({ ...day, windows: [], bookings: [] } as DaySummary).state).toBe("unscheduled");
expect(todayStatus({ ...day, windows: [{ start_time: "16:45", end_time: "19:30" }], bookings: [] } as DaySummary).state).toBe("open");
expect(todayStatus({ ...day, windows: [{ start_time: "16:45", end_time: "19:30" }], bookings: [booking] } as DaySummary).state).toBe("booked");
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- src/lib/booking/calendar.test.ts`
Expected: FAIL because `todayStatus` does not exist.

- [ ] **Step 3: Implement `todayStatus` and the home card**

`todayStatus` returns `unscheduled` when no day or no windows, `booked` when bookings exist, else `open`. In `src/app/dashboard/page.tsx` fetch today's windows (weekly rules plus today's exceptions) and today's live bookings, then render a `Today` card above `Coming up`: booked state lists patient, time span, service; open state says `"Open today {spans}, nothing booked yet."` with a booking-page link; unscheduled state says `"No hours set for today."` with a `Set hours` link to `/dashboard/schedule`. Keep existing stats and lists unchanged.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- src/lib/booking/calendar.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/booking/calendar.ts src/lib/booking/calendar.test.ts src/app/dashboard/page.tsx
git commit -m "feat: show today bookings or schedule reminder on home" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: Patient-grid guarantee and whole-project verification

**Files:**
- Modify: `src/components/booking/booking-wizard.tsx` (copy only, no logic change unless needed)
- Modify: `README.md` (scheduling section)

**Interfaces:**
- Consumes: All tasks above.
- Produces: Verified branch with docs updated.

- [ ] **Step 1: Confirm the patient path needs no logic change**

Verify `getSlots` plus fixed-15 `computeSlots` already yields only grid starts, and `createBooking` rejects off-grid posts. No new test file; existing `slots.test.ts` grid assertions from Task 3 pin this. If the wizard shows any interval copy, update it to `"Times step every 15 minutes."`.

- [ ] **Step 2: Document scheduling in README**

Add a short section: hours snap to `:00/:15/:30/:45`, multiple windows per day, date hours override the weekly template, durations are multiples of 15, patient starts step every 15 minutes, past days are view-only.

- [ ] **Step 3: Run the complete automated verification suite**

Run:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

Expected: all commands exit 0. Fix any failures before proceeding.

- [ ] **Step 4: Review the complete diff against the spec**

Confirm no free-form time path remains, no interval setting UI remains, no off-grid write path, no unrelated working-tree changes. Run `git diff --check` and require no output.

- [ ] **Step 5: Commit documentation**

```bash
git add src/components/booking/booking-wizard.tsx README.md
git commit -m "docs: document quarter-hour scheduling calendar" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

## Post-deployment Verification

These checks require a test Supabase project. If they cannot be run, mark them blocked rather than claiming they passed.

- [ ] Apply all migrations including `20261201000001_quarter_hour_grid.sql` to a fresh test project.
- [ ] Set weekly hours `16:45-19:30`, add a date with `10:00-12:30` plus `16:15-20:00`, confirm the calendar cell shows both spans.
- [ ] Submit `16:47` via weekly save and confirm rejection with quarter-hour message.
- [ ] Submit a `20`-minute service and confirm rejection.
- [ ] Book as a patient and confirm offered starts are all on `:00/:15/:30/:45` and the booking sits inside a window.
- [ ] Move a booking to `17:07` on the dashboard and confirm rejection; move to `17:15` and confirm success.
- [ ] Open the dashboard home on a day with bookings and confirm the Today card lists them; open on a day with no hours and confirm the schedule reminder links to `/dashboard/schedule`.
- [ ] Expand a past day and confirm no editor is shown.
