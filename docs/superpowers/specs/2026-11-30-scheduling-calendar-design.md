---
title: Scheduling calendar with 15-minute grid
date: 2026-11-30
status: draft for approval
---

# Scheduling calendar — design

## Intent and why

Today setting hours and seeing bookings live in three separate places: weekly hours form, time-off dates form, and a bookings table. There is no calendar, so a day's shape is invisible. Times are free-form, and the patient start-time step is a separate setting that can drift off the consultation grid.

You want the dashboard to be the real home for your time: one calendar where you set open spans, see bookings sitting inside them, and expand a day for detail. Everything snaps to 15 minutes because the shortest consultation is 15 minutes. This makes it easy to program and impossible to misconfigure.

## Goals

- Schedule page becomes one month calendar.
- Each day cell shows its open spans, for example `10:00–12:30, 16:15–20:00`, plus booked vs free counts.
- Tapping a day expands it into a timeline: open blocks with booked consultations inside them, free gaps clearly marked.
- You can set hours for a date right from the expanded day, including multiple windows in one day.
- Weekly hours stay as a reusable template underneath; date-specific hours override the template for that date.
- Dashboard home shows today's bookings if any. If unscheduled, it shows a reminder to schedule.
- Patients pick times held to the same quarter-hour grid.
- New and moved bookings always start and end on the grid.

## Non-goals

- Drag-to-paint week grid.
- Automatic rescheduling or waitlists.
- Patient-facing calendar redesign beyond holding to the grid.
- Changing payment, reminders, or notes.

## Anti-goals

- A calendar that looks full but hides double-bookings or off-grid times would be a failure even if it renders.
- A fast scheduler that only works well on laptop and is fiddly on phone is a failure; you check this on phone.

## Constraints

- Keep existing data: `availability_rules`, `availability_exceptions`, `bookings` with the no-double-booking exclusion.
- Site timezone rules everything: hours are wall-clock in site timezone, bookings stored in UTC.
- Stack: Next.js 16, React 19, Luxon, Supabase. Read `node_modules/next/dist/docs/` before writing code per AGENTS.md.
- `slot_interval_minutes` today allows 5–120. This design locks it to 15.
- Consultation `duration_minutes` today allows 5–480. This design requires multiples of 15.

## Approaches considered

### A — Calendar on the Schedule page (picked)

Schedule page becomes a month calendar. Day cells show open spans and booked/free counts. Expand a day for timeline detail and edit hours there. Weekly hours stay as template. Home shows today or a schedule reminder.

Trades off more build than B, but gives the at-a-glance view asked for without throwing away working rules data.

### B — Keep forms, add enforcement plus day strip

Leave weekly hours and time-off forms where they are, snap every time to :00 / :15 / :30 / :45, force durations to multiples of 15, fix patient starts to every 15 minutes. Add a per-day timeline.

Fastest, easiest to maintain, but no real month calendar — days checked one at a time. Rejected because it misses the easy-glance calendar ask.

### C — Drag-to-paint week grid, Calendly-style

Drag across Monday 16:45–19:30 to set hours. Lovely on laptop, most custom code, fiddly on phone, rebuilds storage. Rejected because it works against the easy-to-program goal.

## Decisions made with you

- Approach A.
- Multiple windows per day in one date, for example 10:00–12:30 and 16:15–20:00.
- 12:20 was a slip; ends stay on :00 / :15 / :30 / :45.
- Grid call (my proposal, you can correct): lock everything to 15 minutes — hours, rescheduling, consultation lengths, patient start times — and remove the custom start-every setting. One grid is easier to program and cannot be misconfigured.
- Home today-view call: show current bookings if any; if unscheduled show a reminder to schedule.

## What's left to the builder

- Quarter-hour time picker UI: dropdown or step=900 time input plus server validation with clear error when off-grid.
- Validation points: weekly rules action, exception action, service duration, reschedule action, slot computation fixed to 15.
- Calendar data: one month fetch for rules + exceptions + live bookings; expanded day reuses slot logic to mark free gaps.
- Migration for duration and time checks: new offerings must be multiples of 15; decide handling of any legacy off-grid rows (reject new, keep old readable).
- Keep `buffer_minutes`, `min_notice_hours`, `max_advance_days` as-is unless they break the grid.
- Empty states: day with no hours says Closed with a Set hours nudge; future day with hours but no bookings says Open, nothing booked yet.
- Tests: grid rejection, multi-window day, booking sits inside window, home reminder logic.

## Open detail carried from conversation

Example day cell:

```
Tue 2 Dec — Open 16:45–19:30
3 booked · 5 free
> expands to: 16:45 Adaeze (30m, paid)
              17:15 FREE · 17:30 FREE
              17:45 Chidi (15m, to verify)
```

Morning question answered: home shows today's bookings without tapping; otherwise a schedule reminder.
