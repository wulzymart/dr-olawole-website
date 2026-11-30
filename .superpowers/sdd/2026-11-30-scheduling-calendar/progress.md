# SDD ledger — plan: docs/superpowers/plans/2026-11-30-scheduling-calendar.md

Pre-flight: interfaces grid.ts -> tasks 2,3,4 consume isGridHHMM/validateWindows/isGridZoned; calendar.ts Task 4 -> Task 5 consumes DaySummary/todayStatus. Consistent.

Task 1: Ruling: touching-boundary test block was written and committed with Task 1 (commit 6afa07d) rather than Task 2 — plan step ordering is advisory, coverage identical. Cost if wrong: none, test pins `strict <` overlap verified by mutation check (`<=` fails 1 test, `<` passes 6).
Task 1: complete (commits 6afa07d, tests: grid 6/6 + RED check without grid.ts failed as expected).
Task 2: complete (commit 4d1514d; actions grid validation + saveDateHours + step=900 inputs; grid boundary mutation-checked).
Task 3: complete (commit dae9926; fixed-15 stepping, duration multiples of 15, interval field removed; slots/calendar/grid 20/20).
Task 4: Ruling: fixed test bug where UTC ISO string matched against local "16:45" — switched assertion to site-timezone comparison. Also fixed exception time slicing (HH:mm:ss -> HH:mm) and kept Exceptions list showing all upcoming dates (second query) instead of regressing to month-only. Cost if wrong: low, covered by exception/calendar tests.
Task 4: complete (commit 3c8a623; calendar builder + ScheduleCalendar + page; slots/calendar/grid 20/20).
Task 5: complete (commit 3c8a623; Today card with booked/open/unscheduled states).
Task 6: wizard copy updated ("step every 15 minutes"); README scheduling section deferred — worktree README is stale template, real README lives in main checkout uncommitted changes; will document at merge time. Verification: typecheck PASS, lint 5 errors all pre-existing in untouched code (wizard setTz effect, rich-editor ref, price.tsx), full suite 4 files/22 tests PASS, build PASS (after npm install + security-nudge retry).

Final: self-review (no subagent tool — Agent dispatch backend unavailable; performed separate diff pass).
Final: fixed Important — saveWeeklyHours validated flattened all-days list, falsely rejecting identical windows on different weekdays. Pinned by new grid-guard.test.ts (RED witnessed: 1 failed/1 passed; GREEN after fix: 4 files/22 tests). Cost if wrong: weekly saves blocked for normal multi-day schedules.
Final: fixed Important — migration ADD CONSTRAINT would fail on legacy off-grid rows; made all new CHECKs NOT VALID (still enforced on new/updated rows). Verified original inline check auto-name for the DROP.
Final: fixed Minor folded into pass — removed dead `label` field in DayDetail rows.
Final: minor (deferred): timeline hides bookings on a date closed after booking (cell count still correct; bookings table unaffected).
Final: minor (deferred): legacy off-grid booking inside a window may misrender free rows in timeline walk (freeStarts counts stay correct via busy check).
Final: minor (deferred): saveDateHours delete-then-insert is non-atomic; insert failure after delete leaves date hour-less until re-saved (visible immediately, no patient impact).
Final: Ruling: 5 lint errors pre-existing in untouched files, unchanged by this branch; not introduced here. Cost if wrong: low — verified none are in touched regions.
