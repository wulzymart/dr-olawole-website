import { describe, expect, it, vi } from "vitest";

const rpc = vi.fn(() => Promise.resolve({ error: null }));
const delChain = { eq: vi.fn(() => Promise.resolve({ error: null })), gte: vi.fn(() => Promise.resolve({ error: null })) };
const ins = vi.fn(() => Promise.resolve({ error: null }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/booking/core", () => ({
  loadSettings: () => Promise.resolve({ site: { timezone: "Africa/Lagos" }, priv: {} }),
}));
vi.mock("@/lib/auth", () => ({
  requireAdmin: () => ({
    supabase: {
      rpc,
      from: () => ({
        delete: () => delChain,
        insert: ins,
      }),
    },
  }),
}));

const { saveDateHours, saveWeeklyHours } = await import("./actions");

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
  it("writes a date in one rpc call without separate delete/insert", async () => {
    const r = await saveDateHours({
      on_date: "2099-12-02",
      is_closed: false,
      windows: [
        { start_time: "10:00", end_time: "12:30" },
        { start_time: "16:15", end_time: "20:00" },
      ],
      note: null,
    });
    expect(r.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith(
      "set_date_hours",
      expect.objectContaining({ p_on_date: "2099-12-02", p_is_closed: false }),
    );
    const sent = rpc.mock.calls[0][1] as { p_windows: unknown };
    expect(sent.p_windows).toEqual([
      { start_time: "10:00", end_time: "12:30" },
      { start_time: "16:15", end_time: "20:00" },
    ]);
    expect(delChain.eq).not.toHaveBeenCalled();
    expect(ins).not.toHaveBeenCalled();
  });

  it("still rejects past dates before touching the database", async () => {
    const r = await saveDateHours({ on_date: "2020-01-01", is_closed: true, windows: [], note: null });
    expect(r.ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
});
