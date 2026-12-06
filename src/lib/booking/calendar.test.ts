import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { buildDaySummaries, buildTimelineRows, parseMonthParam, todayStatus, type DaySummary } from "./calendar";
import type { ScheduleBlock, ScheduleWindow } from "./slots";
import type { Booking } from "@/lib/types";

const tz = "Africa/Lagos";
const now = DateTime.fromISO("2026-12-01T08:00:00", { zone: tz });

const baseArgs = {
  month: "2026-12",
  tz,
  rules: [{ weekday: 2, start_time: "09:00", end_time: "12:00" }],
  exceptions: [] as { on_date: string; is_closed: boolean; start_time: string | null; end_time: string | null }[],
  bookings: [] as Booking[],
  now,
  serviceMinutes: 30,
  bufferMinutes: 0,
  minNoticeHours: 0,
  maxAdvanceDays: 60,
};

const booking = (start_at: string, end_at: string, status: Booking["status"] = "confirmed") =>
  ({ id: "b1", start_at, end_at, status, patient_name: "Adaeze", duration_minutes: 30 } as Booking);

function dayKey(d: DaySummary) {
  return d.date;
}

describe("buildDaySummaries", () => {
  it("uses exception windows instead of the weekly rule, including multiple windows", () => {
    const days = buildDaySummaries({
      ...baseArgs,
      exceptions: [
        { on_date: "2026-12-02", is_closed: false, start_time: "10:00", end_time: "12:30" },
        { on_date: "2026-12-02", is_closed: false, start_time: "16:15", end_time: "20:00" },
      ],
    });
    const wed = days.find((d) => d.date === "2026-12-02")!;
    expect(wed.windows).toEqual([
      { start_time: "10:00", end_time: "12:30" },
      { start_time: "16:15", end_time: "20:00" },
    ]);
    expect(dayKey(wed)).toBe("2026-12-02");
  });

  it("treats a closed exception as a day off", () => {
    const days = buildDaySummaries({
      ...baseArgs,
      exceptions: [{ on_date: "2026-12-02", is_closed: true, start_time: null, end_time: null }],
    });
    expect(days.find((d) => d.date === "2026-12-02")!.windows).toEqual([]);
  });

  it("places a live booking inside its window and removes its start from free time", () => {
    const days = buildDaySummaries({
      ...baseArgs,
      rules: [{ weekday: 3, start_time: "16:45", end_time: "19:30" }],
      bookings: [booking("2026-12-02T16:45:00+01:00", "2026-12-02T17:15:00+01:00")],
    });
    const wed = days.find((d) => d.date === "2026-12-02")!;
    const freeLocal = wed.freeStarts.map((s) => DateTime.fromISO(s).setZone(tz).toFormat("HH:mm"));
    expect(wed.bookings.map((b) => b.id)).toEqual(["b1"]);
    expect(freeLocal).not.toContain("16:45");
    expect(freeLocal).toContain("17:15");
    expect(freeLocal.length).toBeGreaterThan(0);
  });

  it("skips legacy off-grid windows instead of crashing", () => {
    const days = buildDaySummaries({
      ...baseArgs,
      rules: [{ weekday: 3, start_time: "09:07", end_time: "17:00" }],
    });
    expect(days.find((d) => d.date === "2026-12-02")!.windows).toEqual([]);
  });

  it("keeps a UTC booking on the correct site-timezone date", () => {
    // 22:45 UTC is 23:45 Lagos on Dec 2, not Dec 3.
    const days = buildDaySummaries({
      ...baseArgs,
      rules: [
        { weekday: 3, start_time: "00:00", end_time: "23:45" },
        { weekday: 4, start_time: "00:00", end_time: "23:45" },
      ],
      bookings: [booking("2026-12-02T22:45:00Z", "2026-12-02T23:15:00Z")],
    });
    expect(days.find((d) => d.date === "2026-12-02")!.bookings).toHaveLength(1);
    expect(days.find((d) => d.date === "2026-12-03")!.bookings).toHaveLength(0);
  });
});

describe("buildDaySummaries source + blocks", () => {
  // 2026-12-01 is a Tuesday, 2026-12-02 a Wednesday (ISO weekday 3).
  const args = {
    month: "2026-12",
    tz,
    rules: [{ weekday: 3, start_time: "09:00", end_time: "12:00" }],
    exceptions: [] as { on_date: string; is_closed: boolean; start_time: string | null; end_time: string | null }[],
    bookings: [] as Booking[],
    now,
    serviceMinutes: 30,
    bufferMinutes: 0,
    minNoticeHours: 0,
    maxAdvanceDays: 60,
  };
  const day = (days: DaySummary[], key: string) => days.find((d) => d.date === key)!;
  const blockDay = (on_date: string, windows: ScheduleWindow[], is_closed = false) => ({ on_date, is_closed, windows });
  const weekBlock = (days: ReturnType<typeof blockDay>[], overrides: Partial<ScheduleBlock> = {}): ScheduleBlock => ({
    id: "w1",
    scope: "week",
    start_date: "2026-11-30", // Monday
    end_date: "2026-12-06", // Sunday
    label: null,
    created_at: "2026-11-01T00:00:00Z",
    days,
    ...overrides,
  });
  const monthBlock = (days: ReturnType<typeof blockDay>[], overrides: Partial<ScheduleBlock> = {}): ScheduleBlock => ({
    id: "m1",
    scope: "month",
    start_date: "2026-12-01",
    end_date: "2026-12-31",
    label: null,
    created_at: "2026-11-01T00:00:00Z",
    days,
    ...overrides,
  });
  const localTimes = (d: DaySummary) => d.freeStarts.map((s) => DateTime.fromISO(s).setZone(tz).toFormat("HH:mm"));

  it("reports source per day: weekly when a rule matches, none otherwise", () => {
    const days = buildDaySummaries({ ...args });
    expect(day(days, "2026-12-02").source).toBe("weekly");
    expect(day(days, "2026-12-03").source).toBe("none");
    expect(day(days, "2026-12-02").windows).toEqual([{ start_time: "09:00", end_time: "12:00" }]);
  });

  it("reports source 'day' for a day-specific exception, including a closed day", () => {
    const days = buildDaySummaries({
      ...args,
      exceptions: [
        { on_date: "2026-12-02", is_closed: false, start_time: "10:00", end_time: "11:00" },
        { on_date: "2026-12-09", is_closed: true, start_time: null, end_time: null },
      ],
    });
    expect(day(days, "2026-12-02").source).toBe("day");
    expect(day(days, "2026-12-02").windows).toEqual([{ start_time: "10:00", end_time: "11:00" }]);
    expect(day(days, "2026-12-09").source).toBe("day");
    expect(day(days, "2026-12-09").windows).toEqual([]);
    // other days fall back to weekly
    expect(day(days, "2026-12-16").source).toBe("weekly");
  });

  it("honors a week-long block: windows, source, and slots come from the block", () => {
    const days = buildDaySummaries({
      ...args,
      blocks: [weekBlock([blockDay("2026-12-02", [{ start_time: "10:00", end_time: "11:00" }])])],
    });
    const wed = day(days, "2026-12-02");
    expect(wed.source).toBe("week");
    expect(wed.windows).toEqual([{ start_time: "10:00", end_time: "11:00" }]);
    // 30-minute service inside 10:00-11:00 Lagos (UTC+1), 15-minute steps: exactly three starts, no double-counting
    expect(wed.freeStarts).toEqual(["2026-12-02T09:00:00.000Z", "2026-12-02T09:15:00.000Z", "2026-12-02T09:30:00.000Z"]);
    expect(localTimes(wed)).toEqual(["10:00", "10:15", "10:30"]);
    // a covering week block with no entry for a date does not shadow lower layers
    expect(day(days, "2026-12-03").source).toBe("none");
  });

  it("honors a month-long block and keeps weekly fall-through for unset days", () => {
    const days = buildDaySummaries({
      ...args,
      blocks: [monthBlock([blockDay("2026-12-02", [{ start_time: "14:00", end_time: "16:00" }])])],
    });
    const wed = day(days, "2026-12-02");
    expect(wed.source).toBe("month");
    expect(wed.windows).toEqual([{ start_time: "14:00", end_time: "16:00" }]);
    expect(localTimes(wed)).toEqual(["14:00", "14:15", "14:30", "14:45", "15:00", "15:15", "15:30"]);
    // 2026-12-16 is a Wednesday inside the covering month block with no entry:
    // falls through to the recurring weekly rule
    expect(day(days, "2026-12-16").source).toBe("weekly");
    expect(day(days, "2026-12-16").windows).toEqual([{ start_time: "09:00", end_time: "12:00" }]);
  });

  it("falls through a covering week block with no entry to a covering month block", () => {
    const days = buildDaySummaries({
      ...args,
      blocks: [
        weekBlock([blockDay("2026-12-03", [{ start_time: "10:00", end_time: "11:00" }])]),
        monthBlock([blockDay("2026-12-02", [{ start_time: "13:00", end_time: "14:00" }])]),
      ],
    });
    // week block covers 2026-12-02 but has no entry for it; month block entry wins over weekly
    expect(day(days, "2026-12-02").source).toBe("month");
    expect(day(days, "2026-12-02").windows).toEqual([{ start_time: "13:00", end_time: "14:00" }]);
    // week entry beats month entry
    expect(day(days, "2026-12-03").source).toBe("week");
    expect(day(days, "2026-12-03").windows).toEqual([{ start_time: "10:00", end_time: "11:00" }]);
  });

  it("explicit is_closed inside a block closes the day without falling through", () => {
    const days = buildDaySummaries({
      ...args,
      blocks: [weekBlock([blockDay("2026-12-02", [], true)])],
    });
    const wed = day(days, "2026-12-02");
    expect(wed.source).toBe("week");
    expect(wed.windows).toEqual([]);
    expect(wed.freeStarts).toEqual([]);
  });

  it("day-specific schedule overrides a covering week/month block", () => {
    const days = buildDaySummaries({
      ...args,
      exceptions: [{ on_date: "2026-12-02", is_closed: false, start_time: "16:00", end_time: "17:00" }],
      blocks: [
        weekBlock([blockDay("2026-12-02", [{ start_time: "10:00", end_time: "11:00" }])]),
        monthBlock([blockDay("2026-12-02", [{ start_time: "13:00", end_time: "14:00" }])]),
      ],
    });
    const wed = day(days, "2026-12-02");
    expect(wed.source).toBe("day");
    expect(wed.windows).toEqual([{ start_time: "16:00", end_time: "17:00" }]);
    expect(localTimes(wed)).toEqual(["16:00", "16:15", "16:30"]);
  });

  it("day-specific closed overrides a covering block", () => {
    const days = buildDaySummaries({
      ...args,
      exceptions: [{ on_date: "2026-12-02", is_closed: true, start_time: null, end_time: null }],
      blocks: [weekBlock([blockDay("2026-12-02", [{ start_time: "10:00", end_time: "11:00" }])])],
    });
    const wed = day(days, "2026-12-02");
    expect(wed.source).toBe("day");
    expect(wed.windows).toEqual([]);
    expect(wed.freeStarts).toEqual([]);
  });

  it("does not double-count slots when a block entry overlaps the recurring weekly rule", () => {
    const days = buildDaySummaries({
      ...args,
      blocks: [weekBlock([blockDay("2026-12-02", [{ start_time: "09:00", end_time: "12:00" }])])],
    });
    const wed = day(days, "2026-12-02");
    const withoutBlocks = buildDaySummaries({ ...args }).find((d) => d.date === "2026-12-02")!;
    // same single window, same slots, no duplicates
    expect(wed.windows).toEqual(withoutBlocks.windows);
    expect(wed.freeStarts).toEqual(withoutBlocks.freeStarts);
    expect(new Set(wed.freeStarts).size).toBe(wed.freeStarts.length);
    expect(wed.freeStarts.length).toBe(11); // 09:00..11:30 Lagos in 15-min steps
    expect(wed.source).toBe("week");
    expect(withoutBlocks.source).toBe("weekly");
  });

  it("keeps the validateWindow filter for legacy off-grid block windows", () => {
    const days = buildDaySummaries({
      ...args,
      blocks: [weekBlock([blockDay("2026-12-02", [{ start_time: "09:07", end_time: "17:00" }])])],
    });
    const wed = day(days, "2026-12-02");
    expect(wed.windows).toEqual([]);
    expect(wed.freeStarts).toEqual([]);
    // still no fall-through to the weekly rule
    expect(wed.source).toBe("week");
  });

  it("bookings still block slots inside block-provided windows", () => {
    const days = buildDaySummaries({
      ...args,
      bookings: [booking("2026-12-02T10:00:00+01:00", "2026-12-02T10:30:00+01:00")],
      blocks: [weekBlock([blockDay("2026-12-02", [{ start_time: "10:00", end_time: "11:00" }])])],
    });
    const wed = day(days, "2026-12-02");
    expect(wed.bookings).toHaveLength(1);
    expect(wed.freeStarts).toEqual(["2026-12-02T09:30:00.000Z"]); // only 10:30 local remains
  });

  it("existing slot output is unchanged when blocks are omitted", () => {
    const withEmpty = buildDaySummaries({ ...args, blocks: [] });
    const without = buildDaySummaries({ ...args });
    expect(without).toEqual(withEmpty);
  });
});

describe("todayStatus", () => {
  const mk = (windows: DaySummary["windows"], bookings: Booking[]) =>
    ({ date: "2026-12-02", windows, bookings, freeStarts: [], isPast: false, source: "none" }) as DaySummary;
  it("classifies home states", () => {
    expect(todayStatus(undefined).state).toBe("unscheduled");
    expect(todayStatus(mk([], [])).state).toBe("unscheduled");
    expect(todayStatus(mk([{ start_time: "16:45", end_time: "19:30" }], [])).state).toBe("open");
    expect(todayStatus(mk([{ start_time: "16:45", end_time: "19:30" }], [booking("2026-12-02T16:45:00+01:00", "2026-12-02T17:15:00+01:00")])).state).toBe("booked");
  });
});

describe("buildTimelineRows", () => {
  const mk = (windows: DaySummary["windows"], bookings: Booking[]) =>
    ({ date: "2026-12-02", windows, bookings, freeStarts: [], isPast: false, source: "none" }) as DaySummary;

  it("renders a booking on a closed date", () => {
    const rows = buildTimelineRows(mk([], [booking("2026-12-02T16:45:00+01:00", "2026-12-02T17:15:00+01:00")]), tz);
    expect(rows.filter((r) => r.booking).map((r) => r.booking!.id)).toEqual(["b1"]);
  });

  it("renders an off-grid legacy booking once and never marks its span free", () => {
    const b = { ...booking("2026-12-02T16:47:00+01:00", "2026-12-02T17:17:00+01:00"), id: "legacy" };
    const rows = buildTimelineRows(mk([{ start_time: "16:45", end_time: "19:30" }], [b]), tz);
    const booked = rows.filter((r) => r.booking);
    expect(booked).toHaveLength(1);
    expect(booked[0].booking!.id).toBe("legacy");
    const freeTimes = rows.filter((r) => !r.booking && r.time !== "").map((r) => r.time);
    expect(freeTimes).not.toContain("16:45");
    expect(freeTimes).not.toContain("17:00");
    expect(freeTimes).toContain("17:30");
  });

  it("keeps the normal on-grid walk unchanged", () => {
    const rows = buildTimelineRows(
      mk([{ start_time: "16:45", end_time: "18:00" }], [booking("2026-12-02T16:45:00+01:00", "2026-12-02T17:15:00+01:00")]),
      tz,
    );
    expect(rows.map((r) => (r.booking ? `booked@${r.time}` : r.time === "" ? "break" : `free@${r.time}`))).toEqual([
      "booked@16:45",
      "free@17:15",
      "free@17:30",
      "free@17:45",
    ]);
  });
});

describe("parseMonthParam", () => {
  it("falls back to the current month for missing or invalid input", () => {
    expect(parseMonthParam(undefined, tz, now)).toBe("2026-12");
    expect(parseMonthParam("2026-13", tz, now)).toBe("2026-12");
    expect(parseMonthParam("december", tz, now)).toBe("2026-12");
    expect(parseMonthParam("2027-01", tz, now)).toBe("2027-01");
  });
});

