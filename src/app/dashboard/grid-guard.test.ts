import { describe, expect, it, vi } from "vitest";

const rpc = vi.fn(() => Promise.resolve({ error: null }));
const adminRpc = vi.fn(() => Promise.resolve({ error: null }));
const delChain = { eq: vi.fn(() => Promise.resolve({ error: null })), gte: vi.fn(() => Promise.resolve({ error: null })) };
const ins = vi.fn(() => Promise.resolve({ error: null }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/booking/core", () => ({
  loadSettings: () => Promise.resolve({ site: { timezone: "Africa/Lagos" }, priv: {} }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ rpc: adminRpc }),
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
    // set_date_hours is service-role only: it must go through the admin
    // client, never the RLS-bound user client from requireAdmin().
    expect(adminRpc).toHaveBeenCalledWith(
      "set_date_hours",
      expect.objectContaining({ p_on_date: "2099-12-02", p_is_closed: false }),
    );
    const sent = adminRpc.mock.calls[0][1] as { p_windows: unknown };
    expect(sent.p_windows).toEqual([
      { start_time: "10:00", end_time: "12:30" },
      { start_time: "16:15", end_time: "20:00" },
    ]);
    expect(rpc).not.toHaveBeenCalled();
    expect(delChain.eq).not.toHaveBeenCalled();
    expect(ins).not.toHaveBeenCalled();
  });

  it("still rejects past dates before touching the database", async () => {
    const r = await saveDateHours({ on_date: "2020-01-01", is_closed: true, windows: [], note: null });
    expect(r.ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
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
    expect(adminRpc).not.toHaveBeenCalled();
    expect(ins).not.toHaveBeenCalled();
  });
});
