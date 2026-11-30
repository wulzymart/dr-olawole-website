import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({
  requireAdmin: () => ({
    supabase: {
      from: () => ({
        delete: () => ({ gte: () => Promise.resolve({ error: null }) }),
        insert: () => Promise.resolve({ error: null }),
      }),
    },
  }),
}));

const { saveWeeklyHours } = await import("./actions");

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
