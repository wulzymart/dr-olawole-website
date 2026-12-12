# Week-long & month-long schedules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Also REQUIRED: superpowers:test-driven-development for each task.

**Goal:** Add week-long and month-long schedules on top of the existing recurring weekly + day-specific layers, with precedence **day-specific > week-long > month-long > recurring weekly** and fall-through for unset days inside a covering block.

**Architecture:** Additive PostgreSQL schema (`schedule_blocks` + `schedule_block_days` + `schedule_block_windows`); a single pure `resolveDayWindows(date, layers)` in `src/lib/booking/slots.ts` used by `computeSlots`, `buildDaySummaries`, and patient `availableSlots`; atomic server actions `saveScheduleBlock`/`deleteScheduleBlock`; schedule-page UI for week/month blocks + per-day source label. Existing `availability_rules`, `availability_exceptions`, `set_date_hours`, `saveWeeklyHours`, `saveDateHours`, `addException`, `deleteException` are unchanged.

**Tech Stack:** Next.js 16, React 19, TypeScript, Luxon, Drizzle ORM, PostgreSQL, Zod, Vitest, `sonner`. Test runner `npm test`; `npm run lint`; `npm run typecheck`; `npm run build`.

**Spec:** `docs/superpowers/specs/2026-12-06-scheduling-week-month-schedules-design.md`

## Global Constraints

- **Read `node_modules/next/dist/docs/` before writing any code** (`AGENTS.md`: this Next.js has breaking changes vs training data); honor its deprecation notices. Do not assume Next.js APIs from memory.
- Precedence **day > week > month > recurring weekly**; first scope **with an entry** for a date wins; a covering block with no `schedule_block_days` row for a date **falls through** (does not shadow); explicit `is_closed` closes; day-specific always highest.
- Week block = calendar **Mon–Sun** (`start_date` Monday, `end_date` = `start_date + 6`); month block = calendar month (`start_date` 1st, `end_date` last day); `start_date`/`end_date`/`on_date` are **site-local** `yyyy-MM-dd`, no per-block tz; wall-clock in `site_settings.timezone` (Luxon); bookings UTC.
- **No overlapping blocks in same scope** (`week` vs `month` separate); app reject + deterministic tiebreak **narrower range → most recently created → higher id**.
- 15-minute grid (`isGridHHMM`, `HH:mm` :00/:15/:30/:45); `end_time > start_time`; per-day **non-overlap**; **≤8 windows/day**; `is_closed` ⇒ no windows; closed+windows same day rejected; quarter-hour DB `CHECK`s.
- `note`/`label` admin-only, `<=160`, never sent to patients; `requireAdmin` on all new actions; `ActionResult` `{ok,message?,id?}`/`{ok:false,error}`; `firstIssue`; `hhmm`; `validateWindows`.
- **Additive migration** `drizzle/0006_schedule_blocks.sql` (top is `0005`); no backfill; `ON DELETE CASCADE`; no change to `set_date_hours`; `revalidatePath("/dashboard/schedule")`.
- No double-booking change; `buffer_minutes`, `min_notice_hours`, `max_advance_days`, `LIVE_STATUSES`, service durations unchanged; past days view-only; **no new dependencies**; Drizzle + `pg_advisory_xact_lock`, app transactions (matches existing patterns).
- `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` must pass; conventional commits per task.

## Review Focus

1. **Fall-through on unset days inside a covering block** — a week/month block with no `schedule_block_days` row for a date must NOT shadow lower layers; only an explicit row (hours or `is_closed`) at higher scope wins. (Most likely to bite; pinned in `resolveDayWindows` tests.)
2. **Day always wins** — a `availability_exceptions` row for a date overrides week + month + weekly even when those have entries; `is_closed` day closes; `addException`-added rows count. 
3. **Week vs month vs weekly ordering + tiebreak** — week-block entry beats month; covering-week-no-entry falls to month; nothing at any scope falls to recurring weekly; same-scope overlap rejected and deterministic tiebreak applied.
4. **Patient parity** — `availableSlots` loads blocks overlapping `[from,to]` + days/windows and uses the same `resolveDayWindows`; `createBooking` re-check still authoritative; no-double-booking unaffected.
5. **Block range + validation integrity** — week Mon–Sun exactly 7; month calendar 1st→last; `on_date` inside range; `end>start`; no in-day overlap; quarter-hour; ≤8; closed-no-windows; same-scope no-overlap; atomic replace; admin-only `label`/`note`.

---

## File Structure

**Create:**
- `src/lib/booking/schedule-blocks.ts` — DB loader `loadScheduleBlocks` + normalized types + `validateBlockDays` + `assertNoOverlap` (DB-facing helpers; pure parts re-exported for tests).
- `src/components/dashboard/schedule-block-editor.tsx` — week-long + month-long editor (reused for both scopes).
- `drizzle/0006_schedule_blocks.sql` — migration.
- `src/lib/booking/schedule-blocks.test.ts` — pure validation/overlap tests (plus resolution tests live in `slots.test.ts`).
- `src/app/dashboard/schedule-blocks.test.ts` — action atomicity tests (mirrors `grid-guard.test.ts`).

**Modify:**
- `src/lib/db/schema.ts` — add `scheduleBlocks`, `scheduleBlockDays`, `scheduleBlockWindows`.
- `src/lib/booking/slots.ts` — add `ScheduleBlock`/`ScheduleWindow`/`BlockDay`/`DaySource` types; `blocks` optional on `SlotInput`; pure `resolveDayWindows`; `computeSlots` uses it. `Rule`/`Exception` unchanged.
- `src/lib/booking/calendar.ts` — `buildDaySummaries` takes `blocks`; `DaySummary.source`; uses `resolveDayWindows`.
- `src/lib/booking/core.ts` — `availableSlots` loads + passes `blocks`.
- `src/app/dashboard/actions.ts` — `saveScheduleBlock`, `deleteScheduleBlock`.
- `src/app/dashboard/schedule/page.tsx` — load blocks for month; render week/month sections; pass `blocks` + upcoming lists.
- `src/app/dashboard/page.tsx` — load blocks for today; pass to `buildDaySummaries`.
- `src/components/dashboard/schedule-calendar.tsx` — pass `blocks`; per-day `source` label + override note.
- `src/components/dashboard/schedule-editor.tsx` — no behavior change (context text may note precedence); exports reused types. (Only edit if needed.)
- `README.md` — Scheduling section updated for week/month + precedence. (docs)
- `src/app/dashboard/grid-guard.test.ts` — unchanged; new tests in separate file.
- `src/lib/booking/slots.test.ts`, `src/lib/booking/calendar.test.ts` — extend.
- `src/lib/db/schema.ts` generated migration meta after `npm run db:generate`.

---

## Tasks

### Task 0: Baseline + read framework docs

- [ ] **Step 1: Read framework docs** — read `node_modules/next/dist/docs/` (App Router, server actions, revalidation, route/params) per `AGENTS.md`. Note any breaking changes affecting `src/app/dashboard`.
- [ ] **Step 2: Baseline green** — Run `npm run lint && npm run typecheck && npm test`. Expected: PASS (record pre-existing failures, if any, to not attribute later).

### Task 1: Pure `resolveDayWindows` + types (TDD, no DB)

**Files:** Modify `src/lib/booking/slots.ts`; Test `src/lib/booking/slots.test.ts`.

**Interfaces — Produces:**
```ts
export interface ScheduleWindow { start_time: string; end_time: string }
export interface BlockDay { on_date: string; is_closed: boolean; windows: ScheduleWindow[] }
export interface ScheduleBlock {
  id: string; scope: "week" | "month";
  start_date: string; end_date: string;          // yyyy-MM-dd inclusive, site-local
  label: string | null; created_at: string;      // created_at ISO; tiebreak
  days: BlockDay[];                              // only explicitly-set days
}
export type DaySource = "day" | "week" | "month" | "weekly" | "none";
export interface ResolvedDay { windows: ScheduleWindow[]; source: DaySource }
export function resolveDayWindows(
  date: string,                                   // yyyy-MM-dd site-local
  layers: { rules: Rule[]; exceptions: Exception[]; blocks?: ScheduleBlock[] },
  weekday?: number,                               // ISO 1..7; derived from `date` when omitted
): ResolvedDay
```
- `SlotInput` gains `blocks?: ScheduleBlock[]`. `computeSlots` per day calls `resolveDayWindows(key, { rules, exceptions, blocks })`.
- Reuse `Exception` (`on_date`,`is_closed`,`start_time`,`end_time`). Window order sorted; dedupe.

- [ ] **Step 1: Write failing tests** (`slots.test.ts`, `describe("resolveDayWindows")`): day-beats-week-beats-month-beats-weekly; fall-through when block covers but no `BlockDay` row; explicit `is_closed` in block closes; `is_closed` day exception closes; multi-window merge+sort; weekly fallback; `source` values; tiebreak narrower→newer→id; `blocks` omitted ⇒ current behavior unchanged.
- [ ] **Step 2: Run** `npm test -- slots.test.ts`. Expected: FAIL (`resolveDayWindows` not defined).
- [ ] **Step 3: Implement `resolveDayWindows`** order per Global Constraints; rewrite `computeSlots` window selection; keep rest of slot math byte-for-byte. `blocks` optional default `[]`.
- [ ] **Step 4: Run** `npm test -- slots.test.ts`. Expected: PASS; existing `computeSlots` tests still PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(booking): shared resolveDayWindows with week/month precedence"`.

### Task 2: `buildDaySummaries` uses resolver + `source` (TDD)

**Files:** Modify `src/lib/booking/calendar.ts`; Test `src/lib/booking/calendar.test.ts`.

- [ ] **Step 1: Write failing tests** — `source` correct per day; `blocks` honored; day-override; fall-through; existing cases unchanged.
- [ ] **Step 2: Run** `npm test -- calendar.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `buildDaySummaries(args & { blocks?: ScheduleBlock[] })`; `DaySummary` += `source: DaySource`; replace duplicated resolution with `resolveDayWindows`; keep `validateWindow` filter; per-day slot computation unchanged (pass `blocks` through; `busy` = day bookings; `exceptions:[]`/`rules` handling as today — pass full layers since computeSlots re-resolves; ensure no double-count). `todayStatus` unchanged.
- [ ] **Step 4: Run** `npm test -- calendar.test.ts`. Expected: PASS + existing PASS.
- [ ] **Step 5: Commit**.

### Task 3: Schema + additive migration (TDD light)

**Files:** Modify `src/lib/db/schema.ts`; Create `drizzle/0006_schedule_blocks.sql`.

**Drizzle (match existing style; `createdAt`/`updatedAt`, `check`, `index`, `sql`):**
```ts
export const scheduleBlocks = pgTable("schedule_blocks", {
  id: uuid().primaryKey().defaultRandom(),
  scope: text().notNull(),                                  // 'week' | 'month'
  start_date: date().notNull(),
  end_date: date().notNull(),
  label: text(),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  check("schedule_blocks_scope_check", sql`${t.scope} in ('week','month')`),
  check("schedule_blocks_order_check", sql`${t.end_date} >= ${t.start_date}`),
  check("schedule_blocks_week_check", sql`${t.scope} <> 'week' or ${t.end_date} = ${t.start_date} + 6`),
  check("schedule_blocks_month_check", sql`${t.scope} <> 'month' or (${t.start_date} = date_trunc('month', ${t.start_date})::date and ${t.end_date} = (date_trunc('month', ${t.start_date}) + interval '1 month' - interval '1 day')::date)`),
  index("schedule_blocks_range_idx").on(t.scope, t.start_date, t.end_date),
]);
export const scheduleBlockDays = pgTable("schedule_block_days", {
  id: uuid().primaryKey().defaultRandom(),
  block_id: uuid().notNull().references(() => scheduleBlocks.id, { onDelete: "cascade" }),
  on_date: date().notNull(),
  is_closed: boolean().notNull().default(false),
  note: text(),
}, (t) => [
  unique("schedule_block_days_block_date_uq").on(t.block_id, t.on_date),
  index("schedule_block_days_date_idx").on(t.on_date),
]);
export const scheduleBlockWindows = pgTable("schedule_block_windows", {
  id: uuid().primaryKey().defaultRandom(),
  block_day_id: uuid().notNull().references(() => scheduleBlockDays.id, { onDelete: "cascade" }),
  start_time: time().notNull(),
  end_time: time().notNull(),
}, (t) => [
  check("schedule_block_windows_order", sql`${t.end_time} > ${t.start_time}`),
  check("schedule_block_windows_quarter_hour", sql`
    extract(minute from ${t.start_time}) in (0,15,30,45) and extract(second from ${t.start_time}) = 0
    and extract(minute from ${t.end_time}) in (0,15,30,45) and extract(second from ${t.end_time}) = 0`),
]);
```
(`on_date` within parent range enforced app-side; noted Q2. `label`/`note` <=160 enforced app-side. `end_time` seconds=0 check — `availability_exceptions` checks only minute on end; match `schedule_block_windows_quarter_hour` accordingly: include `extract(second from end_time)=0`. Existing `availability_rules` checks seconds; mirror.)

- [ ] **Step 1:** `npm run db:generate -- --name schedule_blocks`. Expected: `drizzle/0006_*.sql`.
- [ ] **Step 2:** Hand-verify SQL matches above + no unintended changes; rename to `drizzle/0006_schedule_blocks.sql`.
- [ ] **Step 3:** `npm run typecheck`. Expected: PASS. 
- [ ] **Step 4:** `npm run db:initialize` against a scratch DB (see `docs`; `RUN_AUTH_INTEGRATION` style) to prove migration applies on legacy schema. Expected: PASS. (Or `npm run test:deployment`.)
- [ ] **Step 5:** Commit.

### Task 4: `loadScheduleBlocks` loader + pure validation (TDD)

**Files:** Create `src/lib/booking/schedule-blocks.ts`; Test `src/lib/booking/schedule-blocks.test.ts`.

**Interfaces — Produces:**
```ts
export async function loadScheduleBlocks(
  db: ReturnType<typeof import("@/lib/db").getDb>,
  from: string, to: string,                        // yyyy-MM-dd inclusive site-local
): Promise<ScheduleBlock[]>                        // overlap: start_date <= to && end_date >= from; days+windows joined; sorted
export interface BlockDayInput { on_date: string; is_closed: boolean; windows: ScheduleWindow[] }
export function validateBlockRange(scope: "week"|"month", start_date: string, end_date: string): string | null
export function validateBlockDays(days: BlockDayInput[], start_date: string, end_date: string): string | null  // on_date in range; per-day grid; end>start; no in-day overlap; <=8; closed⇒no windows; reject closed+windows
export function blocksOverlap(scope, start, end, existing: {scope,start_date,end_date,id}[], excludeId?: string): boolean
export function blockTiebreakCmp(a: ScheduleBlock, b: ScheduleBlock): number  // narrower→newer→id; exported for tests
```
- pure `validateBlockRange`/`validateBlockDays`/`blocksOverlap` tested; `loadScheduleBlocks` tested with a mock `db` (as in `grid-guard.test.ts`) or integration. Reuse `isGridHHMM`/`validateWindows`.
- `validateBlockRange`: `week` ⇒ `end == start+6` & start is Monday(ISO1); `month` ⇒ 1st→last; `end>=start`. (String compare `yyyy-MM-dd` safe.) Use Luxon for calendar math.

- [ ] **Step 1-4:** TDD; **Step 5:** Commit.

### Task 5: `saveScheduleBlock` + `deleteScheduleBlock` (TDD, atomic)

**Files:** Modify `src/app/dashboard/actions.ts`; Test `src/app/dashboard/schedule-blocks.test.ts`. 

```ts
export async function saveScheduleBlock(raw: unknown): Promise<ActionResult>
export async function deleteScheduleBlock(id: string): Promise<ActionResult>
```
Zod `scheduleBlockSchema`: `{ id?: uuid, scope: enum['week','month'], start_date, end_date, label?: string<=160|null, days: BlockDayInput[] }`. `requireAdmin`. Validate (Task 4). Reject `blocksOverlap`. **Transaction + `pg_advisory_xact_lock(hashtextextended('schedule blocks',0))`:** insert/update block; `set updated_at=now()`; delete `schedule_block_days` for block (cascade windows); insert days + windows. `revalidatePath("/dashboard/schedule")`. `deleteScheduleBlock`: delete; revalidate. `label`/`note` admin-only.

- [ ] **Step 1: Write failing tests** mirroring `grid-guard.test.ts` mocks: rejects off-grid; rejects `end<=start`; rejects in-day overlap; rejects `on_date` outside range; rejects closed+windows; rejects >8; rejects bad week/month range; rejects same-scope overlap; rejects unauthenticated; **atomicity: single transaction; deletes then reinserts days; advisory lock taken**; delete cascades.
- [ ] **Step 2-4:** TDD. **Step 5:** Commit.

### Task 6: Patient `availableSlots` uses blocks (TDD)

**Files:** Modify `src/lib/booking/core.ts`. 

- [ ] **Step 1:** test that `availableSlots` includes block layers (parity with `resolveDayWindows`); day override still wins; no-double-booking unchanged. (Mock db; or integration.)
- [ ] **Step 2-4:** `availableSlots` `Promise.all` adds `loadScheduleBlocks(db, from, to)`; passes `blocks`. Keep exceptions filter `[from,to]`. **Step 5:** Commit.

### Task 7: Schedule page + home wiring (server)

**Files:** Modify `src/app/dashboard/schedule/page.tsx`, `src/app/dashboard/page.tsx`, `src/components/dashboard/schedule-calendar.tsx`.

- schedule page: `loadScheduleBlocks(db, monthFirst, monthLast)`; pass `blocks` to `buildDaySummaries` + `ScheduleCalendar`; query upcoming week blocks + month blocks for lists; render **Week-long** + **Month-long** `ScheduleBlockEditor` sections; keep Calendar → Week → Month → Weekly hours → Time-off order.
- home `page.tsx`: `loadScheduleBlocks(db, today, today)`; pass `blocks`. 
- `schedule-calendar.tsx`: accept `blocks`; per-day `source` label ("Applies now: …"); note saving a day overrides week/month/recurring; per-day editor unchanged (`saveDateHours`).
- [ ] TDD where pure; run `npm run typecheck`, `npm test`. Commit.

### Task 8: `ScheduleBlockEditor` component (week + month)

**File:** Create `src/components/dashboard/schedule-block-editor.tsx`. 

- Props `{ scope, initial?, defaultStartDate, rules?, existingDays? }`; reuse `WeeklyHours`-style day rows; produce `days[]`; call `saveScheduleBlock`; `saveScheduleBlock` delete via `deleteScheduleBlock`. Week: 7 days; Month: all dates in month; unset day omitted (fall-through); explicit closed; optional "apply same hours to all"; **not** patient-facing. `sonner`, pending, a11y labels, mobile-safe. 
- Week picker (Mon date input; snap to Monday); month picker (`<input type="month">`; derive 1st/last). 
- TDD pure helpers extracted (`weekRange`, `monthRange`, `applyToAll`, `toDaysPayload`) tested; component render smoke. Commit.

### Task 9: Docs + full verification

- [ ] Update `README.md` Scheduling section: week/month schedules, precedence day>week>month>weekly, fall-through, calendar per-day override. 
- [ ] `npm run lint && npm run typecheck && npm test && npm run build`. Expected PASS. 
- [ ] Commit.

---

## Review Focus coverage (self-check mapping)

1. Fall-through — Task 1 tests + `resolveDayWindows`. 2. Day always wins — Task 1/2 + existing exception tests. 3. Week>month>weekly + tiebreak + no-overlap — Task 1 + Task 4 + Task 5. 4. Patient parity — Task 6. 5. Range + validation + atomicity — Task 4 + Task 5 + Task 3. 

## Self-review notes

- Every spec requirement maps to a task; no spec change introduced. `Q1` JSONB-vs-child-rows resolved: child rows. `Q2` `on_date`-in-range: app-level. `set...` SQL fn vs transaction: Drizzle transaction + advisory lock (matches `saveWeeklyHours`); `set_date_hours` untouched for day layer. `Q5` past-block creation: reject only insofar as UI marks past view-only; server range validation does not forbid past blocks (non-goal; harmless). 
- `computeSlots`/`buildDaySummaries`/`availableSlots` share `resolveDayWindows` (no third copy). 
- Types consistent: `ScheduleBlock`, `ScheduleWindow`, `BlockDay`, `BlockDayInput`, `DaySource`, `ResolvedDay`, `scheduleBlocks/scheduleBlockDays/scheduleBlockWindows`, `loadScheduleBlocks`, `validateBlockRange`, `validateBlockDays`, `blocksOverlap`, `blockTiebreakCmp`, `saveScheduleBlock`, `deleteScheduleBlock`. 
- No `TBD`; no transcript bodies. 

## Execution Handoff

**Plan complete and saved to `docs/superpowers/plans/2026-12-06-scheduling-week-month-schedules.md`. Please review the plan. Which execution approach would you prefer?**

- **Subagent-driven** — A fresh subagent implements each task and a fresh reviewer checks it before the next one starts, then a whole-branch review at the end. Most thorough; costs a fresh context per task and per review. (REQUIRED SUB-SKILL: superpowers:subagent-driven-development)
- **Native** — I implement every task myself in this session, then one fresh reviewer checks the whole branch. Cheapest and fastest; no independent review until the end. (REQUIRED SUB-SKILL: superpowers:executing-plans)

**Recommendation: Subagent-driven**, because this is ~8 interdependent tasks sharing one `resolveDayWindows` contract, a schema migration, and a hot patient-booking path; per-task fresh review reduces regression risk. 

No code has been written; nothing has been committed.
