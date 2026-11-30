import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { buildDaySummaries, buildTimelineRows, parseMonthParam, todayStatus, type DaySummary } from "./calendar";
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

describe("todayStatus", () => {
  const mk = (windows: DaySummary["windows"], bookings: Booking[]) =>
    ({ date: "2026-12-02", windows, bookings, freeStarts: [], isPast: false }) as DaySummary;
  it("classifies home states", () => {
    expect(todayStatus(undefined).state).toBe("unscheduled");
    expect(todayStatus(mk([], [])).state).toBe("unscheduled");
    expect(todayStatus(mk([{ start_time: "16:45", end_time: "19:30" }], [])).state).toBe("open");
    expect(todayStatus(mk([{ start_time: "16:45", end_time: "19:30" }], [booking("2026-12-02T16:45:00+01:00", "2026-12-02T17:15:00+01:00")])).state).toBe("booked");
  });
});

describe("buildTimelineRows", () => {
  const mk = (windows: DaySummary["windows"], bookings: Booking[]) =>
    ({ date: "2026-12-02", windows, bookings, freeStarts: [], isPast: false }) as DaySummary;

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

