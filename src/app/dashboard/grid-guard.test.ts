import { describe, expect, it, vi } from "vitest";

import { querySql } from "@/lib/db/test-query";

const execute = vi.fn();
const remove = vi.fn();
const values = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/booking/core", () => ({
  loadSettings: () => Promise.resolve({ site: { timezone: "Africa/Lagos" }, priv: {} }),
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    execute,
    transaction: async (run: (tx: unknown) => unknown) => run({ execute, delete: remove, insert: () => ({ values }) }),
  }),
}));
vi.mock("@/lib/auth", () => ({ requireAdmin: vi.fn() }));

const { saveDateHours, saveWeeklyHours, rescheduleBooking } = await import("./actions");

describe("saveWeeklyHours grid", () => {
  it("accepts identical windows on different weekdays", async () => {
    const r = await saveWeeklyHours([
      { weekday: 1, start_time: "09:00", end_time: "12:00" },
      { weekday: 2, start_time: "09:00", end_time: "12:00" },
    ]);
    expect(r).toEqual({ ok: true, message: "Weekly hours saved" });
  });

  it("rejects off-grid times", async () => {
    const r = await saveWeeklyHours([{ weekday: 1, start_time: "09:07", end_time: "12:00" }]);
    expect(r.ok).toBe(false);
  });
});

describe("saveDateHours atomicity", () => {
  it("writes a date using one parameterized statement", async () => {
    execute.mockClear();
    remove.mockClear();
    values.mockClear();
    const windows = [
      { start_time: "10:00", end_time: "12:30" },
      { start_time: "16:15", end_time: "20:00" },
    ];
    const r = await saveDateHours({ on_date: "2099-12-02", is_closed: false, windows, note: null });
    expect(r.ok).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    const { sql, params } = querySql(execute.mock.calls[0][0]);
    expect(sql).toContain("public.set_date_hours($1::date, $2::boolean");
    expect(params).toEqual(["2099-12-02", false, JSON.stringify(windows), null]);
    expect(remove).not.toHaveBeenCalled();
    expect(values).not.toHaveBeenCalled();
  });

  it("still rejects past dates before touching the database", async () => {
    execute.mockClear();
    const r = await saveDateHours({ on_date: "2020-01-01", is_closed: true, windows: [], note: null });
    expect(r.ok).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("rescheduleBooking grid", () => {
  it("rejects off-grid times without touching the database", async () => {
    const r = await rescheduleBooking({
      id: "00000000-0000-4000-8000-000000000000",
      date: "2099-12-02",
      time: "17:07",
      notify: false,
    });
    expect(r).toEqual({ ok: false, error: "Use quarter-hour times like 16:45." });
    expect(execute).not.toHaveBeenCalled();
    expect(values).not.toHaveBeenCalled();
  });
});
