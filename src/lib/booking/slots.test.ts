import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { computeSlots, resolveDayWindows, windowsForDay } from "./slots";
import type { Exception, Rule, ScheduleBlock, ScheduleWindow } from "./slots";

const tz = "Africa/Lagos"; // UTC+1, no daylight saving
const base = {
  tz,
  rules: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start_time: "09:00", end_time: "12:00" })),
  exceptions: [],
  busy: [],
  now: DateTime.fromISO("2026-10-18T00:00:00", { zone: tz }),
  durationMinutes: 30,
  bufferMinutes: 0,
  minNoticeHours: 0,
  maxAdvanceDays: 30,
  from: "2026-10-19",
  to: "2026-10-19",
};
const times = (r: Record<string, string[]>, d: string) =>
  (r[d] ?? []).map((iso) => DateTime.fromISO(iso).setZone(tz).toFormat("HH:mm"));

describe("computeSlots", () => {
  it("offers every interval inside the working window", () => {
    expect(times(computeSlots(base), "2026-10-19")).toEqual(["09:00", "09:15", "09:30", "09:45", "10:00", "10:15", "10:30", "10:45", "11:00", "11:15", "11:30"]);
  });

  it("steps every 15 minutes inside an evening window", () => {
    const evening = computeSlots({ ...base, rules: [{ weekday: 2, start_time: "16:45", end_time: "19:30" }], durationMinutes: 30, from: "2026-10-20", to: "2026-10-20" });
    expect(times(evening, "2026-10-20")[0]).toBe("16:45");
    expect(times(evening, "2026-10-20")).toContain("17:15");
  });

  it("does not let a long session run past closing time", () => {
    const r = computeSlots({ ...base, durationMinutes: 60 });
    expect(times(r, "2026-10-19")).toEqual(["09:00", "09:15", "09:30", "09:45", "10:00", "10:15", "10:30", "10:45", "11:00"]);
  });

  it("removes slots that overlap an existing booking, including the buffer", () => {
    const busy = [{ start_at: "2026-10-19T09:00:00Z", end_at: "2026-10-19T09:30:00Z" }]; // 10:00-10:30 Lagos
    const r = computeSlots({ ...base, busy, bufferMinutes: 15 });
    expect(times(r, "2026-10-19")).toEqual(["09:00", "09:15", "10:45", "11:00", "11:15", "11:30"]);
  });

  it("honours minimum notice", () => {
    const now = DateTime.fromISO("2026-10-19T08:00:00", { zone: tz });
    const r = computeSlots({ ...base, now, minNoticeHours: 2 });
    expect(times(r, "2026-10-19")).toEqual(["10:00", "10:15", "10:30", "10:45", "11:00", "11:15", "11:30"]);
  });

  it("treats a closed exception as a day off", () => {
    const exceptions = [{ on_date: "2026-10-19", is_closed: true, start_time: null, end_time: null }];
    expect(computeSlots({ ...base, exceptions })["2026-10-19"]).toBeUndefined();
  });

  it("uses special hours from an exception instead of the weekly rule", () => {
    const exceptions = [{ on_date: "2026-10-19", is_closed: false, start_time: "14:00", end_time: "15:00" }];
    expect(times(computeSlots({ ...base, exceptions }), "2026-10-19")).toEqual(["14:00", "14:15", "14:30"]);
  });

  it("stops offering days beyond the booking horizon", () => {
    const r = computeSlots({ ...base, maxAdvanceDays: 1, from: "2026-10-18", to: "2026-10-25" });
    expect(Object.keys(r)).toEqual(["2026-10-18", "2026-10-19"]);
  });

  it("applies schedule blocks per day when provided", () => {
    const blocks: ScheduleBlock[] = [{
      id: "week-1",
      scope: "week",
      start_date: "2026-10-19",
      end_date: "2026-10-25",
      label: null,
      created_at: "2026-10-01T00:00:00.000Z",
      days: [{ on_date: "2026-10-19", is_closed: false, windows: [{ start_time: "14:00", end_time: "15:00" }] }],
    }];
    const r = computeSlots({ ...base, blocks });
    expect(times(r, "2026-10-19")).toEqual(["14:00", "14:15", "14:30"]);
  });

  it("omitting blocks keeps current behavior unchanged", () => {
    expect(computeSlots({ ...base })).toEqual(computeSlots({ ...base, blocks: [] }));
  });
});

describe("resolveDayWindows", () => {
  const monday = "2026-10-19"; // ISO weekday 1
  const weeklyRules: Rule[] = [{ weekday: 1, start_time: "09:00", end_time: "12:00" }];
  const noExceptions: Exception[] = [];

  const weekBlock = (overrides: Partial<ScheduleBlock> = {}): ScheduleBlock => ({
    id: "week-1",
    scope: "week",
    start_date: "2026-10-19",
    end_date: "2026-10-25",
    label: null,
    created_at: "2026-10-01T00:00:00.000Z",
    days: [],
    ...overrides,
  });

  const monthBlock = (overrides: Partial<ScheduleBlock> = {}): ScheduleBlock => ({
    id: "month-1",
    scope: "month",
    start_date: "2026-10-01",
    end_date: "2026-10-31",
    label: null,
    created_at: "2026-09-01T00:00:00.000Z",
    days: [],
    ...overrides,
  });

  const window = (start_time: string, end_time: string): ScheduleWindow => ({ start_time, end_time });

  it("weekly fallback when no layer has an entry", () => {
    expect(resolveDayWindows(monday, { rules: weeklyRules, exceptions: noExceptions })).toEqual({
      windows: [window("09:00", "12:00")],
      source: "weekly",
    });
  });

  it("returns closed with source 'none' when nothing matches", () => {
    expect(resolveDayWindows(monday, { rules: [], exceptions: noExceptions })).toEqual({ windows: [], source: "none" });
    // a weekday with no weekly rule is also closed
    expect(resolveDayWindows("2026-10-20", { rules: weeklyRules, exceptions: noExceptions })).toEqual({ windows: [], source: "none" });
  });

  it("derives ISO weekday from date when omitted and honours an explicit weekday", () => {
    const tuesdayRules: Rule[] = [{ weekday: 2, start_time: "09:00", end_time: "10:00" }];
    // 2026-10-19 is a Monday; no Tuesday rule matches
    expect(resolveDayWindows(monday, { rules: tuesdayRules, exceptions: noExceptions }).windows).toEqual([]);
    // explicit weekday=2 matches the Tuesday rule
    expect(resolveDayWindows(monday, { rules: tuesdayRules, exceptions: noExceptions }, 2)).toEqual({
      windows: [window("09:00", "10:00")],
      source: "weekly",
    });
  });

  it("day-specific exception closes the day and never falls through", () => {
    const exceptions: Exception[] = [{ on_date: monday, is_closed: true, start_time: null, end_time: null }];
    const blocks = [
      weekBlock({ days: [{ on_date: monday, is_closed: false, windows: [window("10:00", "11:00")] }] }),
      monthBlock({ days: [{ on_date: monday, is_closed: false, windows: [window("13:00", "14:00")] }] }),
    ];
    expect(resolveDayWindows(monday, { rules: weeklyRules, exceptions, blocks })).toEqual({ windows: [], source: "day" });
  });

  it("day-specific exception windows win and replace lower layers", () => {
    const exceptions: Exception[] = [{ on_date: monday, is_closed: false, start_time: "14:00", end_time: "15:00" }];
    const blocks = [weekBlock({ days: [{ on_date: monday, is_closed: false, windows: [window("10:00", "11:00")] }] })];
    expect(resolveDayWindows(monday, { rules: weeklyRules, exceptions, blocks })).toEqual({
      windows: [window("14:00", "15:00")],
      source: "day",
    });
  });

  it("day beats week beats month beats weekly", () => {
    const weekly = weeklyRules;
    const month = monthBlock({ days: [{ on_date: monday, is_closed: false, windows: [window("12:00", "13:00")] }] });
    const week = weekBlock({ days: [{ on_date: monday, is_closed: false, windows: [window("10:00", "11:00")] }] });
    const day: Exception[] = [{ on_date: monday, is_closed: false, start_time: "14:00", end_time: "15:00" }];

    // month entry beats weekly
    expect(resolveDayWindows(monday, { rules: weekly, exceptions: noExceptions, blocks: [month] })).toEqual({
      windows: [window("12:00", "13:00")],
      source: "month",
    });
    // week entry beats month
    expect(resolveDayWindows(monday, { rules: weekly, exceptions: noExceptions, blocks: [month, week] })).toEqual({
      windows: [window("10:00", "11:00")],
      source: "week",
    });
    // day beats week beats month beats weekly
    expect(resolveDayWindows(monday, { rules: weekly, exceptions: day, blocks: [month, week] })).toEqual({
      windows: [window("14:00", "15:00")],
      source: "day",
    });
  });

  it("a covering block with no BlockDay row for the date falls through (does not shadow)", () => {
    const weekly = weeklyRules;
    // week block covers Monday but has no entry for it
    const weekNoEntry = weekBlock({ days: [{ on_date: "2026-10-20", is_closed: true, windows: [] }] });
    // falls through to weekly
    expect(resolveDayWindows(monday, { rules: weekly, exceptions: noExceptions, blocks: [weekNoEntry] })).toEqual({
      windows: [window("09:00", "12:00")],
      source: "weekly",
    });
    // a covering week block with no entry falls through to a month entry
    const month = monthBlock({ days: [{ on_date: monday, is_closed: false, windows: [window("12:00", "13:00")] }] });
    expect(resolveDayWindows(monday, { rules: weekly, exceptions: noExceptions, blocks: [weekNoEntry, month] })).toEqual({
      windows: [window("12:00", "13:00")],
      source: "month",
    });
  });

  it("a covering week block with no entry does not shadow an entry in another covering week block", () => {
    const withEntry = weekBlock({
      id: "week-with-entry",
      days: [{ on_date: monday, is_closed: false, windows: [window("10:00", "11:00")] }],
    });
    const noEntry = weekBlock({ id: "week-no-entry", start_date: "2026-10-18", end_date: "2026-10-24", days: [] });
    expect(resolveDayWindows(monday, { rules: weeklyRules, exceptions: noExceptions, blocks: [noEntry, withEntry] })).toEqual({
      windows: [window("10:00", "11:00")],
      source: "week",
    });
  });

  it("explicit is_closed in a covering block closes the day without falling through", () => {
    const weekClosed = weekBlock({ days: [{ on_date: monday, is_closed: true, windows: [] }] });
    const month = monthBlock({ days: [{ on_date: monday, is_closed: false, windows: [window("12:00", "13:00")] }] });
    expect(resolveDayWindows(monday, { rules: weeklyRules, exceptions: noExceptions, blocks: [weekClosed, month] })).toEqual({
      windows: [],
      source: "week",
    });
    const monthClosed = monthBlock({ days: [{ on_date: monday, is_closed: true, windows: [] }] });
    expect(resolveDayWindows(monday, { rules: weeklyRules, exceptions: noExceptions, blocks: [monthClosed] })).toEqual({
      windows: [],
      source: "month",
    });
  });

  it("only blocks covering the date are considered", () => {
    const otherWeek = weekBlock({
      start_date: "2026-11-02",
      end_date: "2026-11-08",
      days: [{ on_date: "2026-11-02", is_closed: true, windows: [] }],
    });
    const otherDay = weekBlock({ days: [{ on_date: "2026-10-20", is_closed: true, windows: [] }] });
    expect(resolveDayWindows(monday, { rules: weeklyRules, exceptions: noExceptions, blocks: [otherWeek, otherDay] })).toEqual({
      windows: [window("09:00", "12:00")],
      source: "weekly",
    });
  });

  it("merges multi-window days, sorts them, and dedupes", () => {
    const exceptions: Exception[] = [
      { on_date: monday, is_closed: false, start_time: "13:00", end_time: "14:00" },
      { on_date: monday, is_closed: false, start_time: "09:00", end_time: "10:00" },
      { on_date: monday, is_closed: false, start_time: "09:00", end_time: "10:00" },
    ];
    expect(resolveDayWindows(monday, { rules: weeklyRules, exceptions }).windows).toEqual([
      window("09:00", "10:00"),
      window("13:00", "14:00"),
    ]);

    const block = weekBlock({
      days: [{
        on_date: monday,
        is_closed: false,
        windows: [window("15:00", "16:00"), window("10:00", "11:00"), window("10:00", "11:00"), window("09:00", "09:30")],
      }],
    });
    expect(resolveDayWindows(monday, { rules: weeklyRules, exceptions: noExceptions, blocks: [block] }).windows).toEqual([
      window("09:00", "09:30"),
      window("10:00", "11:00"),
      window("15:00", "16:00"),
    ]);

    const weeklyMulti: Rule[] = [
      { weekday: 1, start_time: "13:00", end_time: "14:00" },
      { weekday: 1, start_time: "09:00", end_time: "10:00" },
    ];
    expect(resolveDayWindows(monday, { rules: weeklyMulti, exceptions: noExceptions }).windows).toEqual([
      window("09:00", "10:00"),
      window("13:00", "14:00"),
    ]);
  });

  it("reports the correct source value", () => {
    const dayEx: Exception[] = [{ on_date: monday, is_closed: true, start_time: null, end_time: null }];
    expect(resolveDayWindows(monday, { rules: weeklyRules, exceptions: dayEx }).source).toBe("day");
    expect(resolveDayWindows(monday, {
      rules: weeklyRules,
      exceptions: noExceptions,
      blocks: [weekBlock({ days: [{ on_date: monday, is_closed: false, windows: [window("10:00", "11:00")] }] })],
    }).source).toBe("week");
    expect(resolveDayWindows(monday, {
      rules: weeklyRules,
      exceptions: noExceptions,
      blocks: [monthBlock({ days: [{ on_date: monday, is_closed: false, windows: [window("10:00", "11:00")] }] })],
    }).source).toBe("month");
    expect(resolveDayWindows(monday, { rules: weeklyRules, exceptions: noExceptions }).source).toBe("weekly");
    expect(resolveDayWindows(monday, { rules: [], exceptions: noExceptions }).source).toBe("none");
  });

  it("tiebreak: narrower range -> most recently created -> higher id", () => {
    const entry = (start_time: string, end_time: string): ScheduleBlock["days"] => [{ on_date: monday, is_closed: false, windows: [window(start_time, end_time)] }];

    // narrower range wins over wider, even when older
    const wideMonth = monthBlock({ id: "wide", start_date: "2026-10-01", end_date: "2026-10-31", created_at: "2026-09-01T00:00:00.000Z", days: entry("12:00", "13:00") });
    const narrowMonth = monthBlock({ id: "narrow", start_date: "2026-10-19", end_date: "2026-10-20", created_at: "2026-08-01T00:00:00.000Z", days: entry("10:00", "11:00") });
    expect(resolveDayWindows(monday, { rules: [], exceptions: noExceptions, blocks: [wideMonth, narrowMonth] }).windows).toEqual([window("10:00", "11:00")]);

    // equal span -> most recently created wins
    const olderWeek = weekBlock({ id: "a", created_at: "2026-10-01T00:00:00.000Z", days: entry("12:00", "13:00") });
    const newerWeek = weekBlock({ id: "a", start_date: "2026-10-18", end_date: "2026-10-24", created_at: "2026-10-05T00:00:00.000Z", days: entry("10:00", "11:00") });
    expect(resolveDayWindows(monday, { rules: [], exceptions: noExceptions, blocks: [olderWeek, newerWeek] }).windows).toEqual([window("10:00", "11:00")]);

    // equal span + equal created_at -> higher id wins
    const lowerId = weekBlock({ id: "a", created_at: "2026-10-01T00:00:00.000Z", days: entry("12:00", "13:00") });
    const higherId = weekBlock({ id: "b", created_at: "2026-10-01T00:00:00.000Z", days: entry("10:00", "11:00") });
    expect(resolveDayWindows(monday, { rules: [], exceptions: noExceptions, blocks: [lowerId, higherId] }).windows).toEqual([window("10:00", "11:00")]);
    // order in the input does not matter
    expect(resolveDayWindows(monday, { rules: [], exceptions: noExceptions, blocks: [higherId, lowerId] }).windows).toEqual([window("10:00", "11:00")]);
  });

  it("blocks omitted or empty keeps current behavior unchanged", () => {
    const exceptions: Exception[] = [{ on_date: "2026-10-20", is_closed: true, start_time: null, end_time: null }];
    const baseline = resolveDayWindows(monday, { rules: weeklyRules, exceptions });
    expect(baseline).toEqual(resolveDayWindows(monday, { rules: weeklyRules, exceptions, blocks: [] }));
    expect(resolveDayWindows(monday, { rules: weeklyRules, exceptions }).windows).toEqual([window("09:00", "12:00")]);
  });
});

describe("windowsForDay", () => {
  const day = DateTime.fromISO("2026-10-19T12:00:00", { zone: tz }); // Monday
  const rules = [{ weekday: 1, start_time: "09:00", end_time: "12:00" }];

  it("falls back to the weekly rule", () => {
    expect(windowsForDay(day, rules, [])).toEqual([{ start: "09:00", end: "12:00" }]);
  });

  it("lets an exception replace the weekly rule", () => {
    const exceptions = [{ on_date: "2026-10-19", is_closed: false, start_time: "14:00", end_time: "15:00" }];
    expect(windowsForDay(day, rules, exceptions)).toEqual([{ start: "14:00", end: "15:00" }]);
  });

  it("closes the day on a closed exception", () => {
    const exceptions = [{ on_date: "2026-10-19", is_closed: true, start_time: null, end_time: null }];
    expect(windowsForDay(day, rules, exceptions)).toEqual([]);
  });

  it("is closed when the weekday has no rule", () => {
    expect(windowsForDay(day, [], [])).toEqual([]);
  });
});
