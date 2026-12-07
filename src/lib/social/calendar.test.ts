import { expect, it } from "vitest";
import { dropTime, groupPostsByDay, queueForDay, unscheduledPosts, visibleRange } from "./calendar";
import type { Slot } from "./queue";

it("groups by local day, not UTC day", () => {
  expect(groupPostsByDay([
    { id: "a", scheduled_at: "2026-12-07T23:30:00.000Z" },
    { id: "b", scheduled_at: "2026-12-08T08:00:00.000Z" },
    { id: "c", scheduled_at: null },
  ], "Africa/Lagos")).toEqual({
    "2026-12-08": [{ id: "a" }, { id: "b" }],
  });
});

it("keeps insertion order inside a day and skips invalid times", () => {
  expect(groupPostsByDay([
    { id: "b", scheduled_at: "2026-12-08T09:00:00.000Z" },
    { id: "bad", scheduled_at: "not-a-time" },
    { id: "a", scheduled_at: "2026-12-08T08:00:00.000Z" },
  ], "Africa/Lagos")).toEqual({ "2026-12-08": [{ id: "b" }, { id: "a" }] });
});

it("keeps unscheduled posts apart for their own section", () => {
  expect(unscheduledPosts([
    { id: "a", scheduled_at: null },
    { id: "b", scheduled_at: "2026-12-08T09:00:00.000Z" },
    { id: "c", scheduled_at: null },
  ])).toEqual([
    { id: "a", scheduled_at: null },
    { id: "c", scheduled_at: null },
  ]);
});

it("splits the visible month and week in the site timezone", () => {
  const month = visibleRange("2026-12-15", "month", "Africa/Lagos");
  expect(month.from.toFormat("yyyy-MM-dd HH:mm")).toBe("2026-12-01 00:00");
  expect(month.to.toFormat("yyyy-MM-dd HH:mm")).toBe("2026-12-31 23:59");

  const week = visibleRange("2026-12-10", "week", "Africa/Lagos");
  expect(week.from.toFormat("yyyy-MM-dd HH:mm")).toBe("2026-12-07 00:00");
  expect(week.to.toFormat("yyyy-MM-dd HH:mm")).toBe("2026-12-13 23:59");

  const day = visibleRange("2026-12-10", "day", "Africa/Lagos");
  expect(day.from.toFormat("yyyy-MM-dd HH:mm")).toBe("2026-12-10 00:00");
  expect(day.to.toFormat("yyyy-MM-dd HH:mm")).toBe("2026-12-10 23:59");
});

it("keeps the local time of day when a post moves to another day", () => {
  // 14:30 UTC is 15:30 in Lagos.
  expect(dropTime(
    { platform: "x", accountId: null, scheduled_at: "2026-12-07T14:30:00.000Z" },
    "2026-12-10",
    "Africa/Lagos",
  )).toBe("2026-12-10T14:30:00Z");
});

it("snaps a move into a free queue slot on the dropped day", () => {
  const slots: Slot[] = [{ weekday: 4, time: "09:00", platform: null, accountId: null, capacity: 1, active: true }];
  // Thursday 10 Dec 2026; the original time is 09:00 Lagos.
  expect(dropTime(
    { platform: "x", accountId: null, scheduled_at: "2026-12-07T08:00:00.000Z" },
    "2026-12-10",
    "Africa/Lagos",
    slots,
  )).toBe("2026-12-10T08:00:00Z");
});

it("falls back to the local time when the queue has no slot that day", () => {
  const slots: Slot[] = [{ weekday: 7, time: "09:00", platform: null, accountId: null, capacity: 1, active: true }];
  expect(dropTime(
    { platform: "x", accountId: null, scheduled_at: "2026-12-07T14:30:00.000Z" },
    "2026-12-10",
    "Africa/Lagos",
    slots,
  )).toBe("2026-12-10T14:30:00Z");
});

it("counts the occupied posts in each queue slot of a day", () => {
  const slots: Slot[] = [
    { weekday: 4, time: "09:00", platform: null, accountId: null, capacity: 2, active: true },
    { weekday: 4, time: "18:00", platform: "x", accountId: null, capacity: 1, active: true },
    { weekday: 5, time: "09:00", platform: null, accountId: null, capacity: 1, active: true },
  ];
  const occupied = [
    { at: "2026-12-10T08:00:00Z", platform: "x" as const, accountId: null },
    { at: "2026-12-10T17:00:00Z", platform: "x" as const, accountId: null },
    { at: "2026-12-10T17:00:00Z", platform: "linkedin" as const, accountId: null },
    // Another Thursday at 09:00: same clock time, different day. It must not
    // count against 10 Dec.
    { at: "2026-12-03T08:00:00Z", platform: "x" as const, accountId: null },
  ];
  expect(queueForDay(slots, occupied, "2026-12-10", "Africa/Lagos")).toEqual([
    { time: "09:00", platform: null, used: 1, capacity: 2 },
    { time: "18:00", platform: "x", used: 1, capacity: 1 },
  ]);
});
