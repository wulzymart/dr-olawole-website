import { DateTime } from "luxon";
import { expect, it } from "vitest";
import { nextSlot, slotsInput, type Slot } from "./queue";

const weekly: Slot[] = [{ weekday: 3, time: "09:00", platform: null, accountId: null, capacity: 1, active: true }];

it("picks the next matching weekly slot in local time", () => {
  const from = DateTime.fromISO("2026-12-07T10:00", { zone: "Africa/Lagos" }); // Monday
  expect(nextSlot(weekly, [], from, "x", null)).toBe("2026-12-09T08:00:00Z"); // Wed 09:00 WAT
});

it("keeps 09:00 local across a DST change", () => {
  const summer = nextSlot(weekly, [], DateTime.fromISO("2026-09-30T10:00", { zone: "America/New_York" }), "x", null);
  const winter = nextSlot(weekly, [], DateTime.fromISO("2026-10-29T00:00", { zone: "America/New_York" }), "x", null);
  expect(summer).toBe("2026-10-07T13:00:00Z"); // 09:00 EDT
  expect(winter).toBe("2026-11-04T14:00:00Z"); // 09:00 EST
});

it("skips inactive slots, wrong platforms and full slots", () => {
  const slots: Slot[] = [
    { weekday: 3, time: "09:00", platform: "instagram", accountId: null, capacity: 1, active: true },
    { weekday: 3, time: "10:00", platform: null, accountId: null, capacity: 1, active: false },
    { weekday: 3, time: "11:00", platform: null, accountId: null, capacity: 1, active: true },
  ];
  const from = DateTime.fromISO("2026-12-07T10:00", { zone: "Africa/Lagos" });
  const occupied = [{ at: "2026-12-09T10:00:00Z", platform: "x" as const, accountId: null }]; // Wed 11:00 WAT
  expect(nextSlot(slots, occupied, from, "x", null)).toBe("2026-12-16T10:00:00Z");
});

it("validates queue slots", () => {
  expect(slotsInput.safeParse([{ weekday: 9, time: "09:00", capacity: 1 }]).success).toBe(false);
  expect(slotsInput.safeParse([{ weekday: 3, time: "09:00", capacity: 1 }]).success).toBe(true);
});
