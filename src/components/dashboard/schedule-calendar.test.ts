import { describe, expect, it, vi } from "vitest";
import type { ScheduleBlock } from "@/lib/booking/slots";

// The component imports this server action; pure helpers don't call it.
vi.mock("@/app/dashboard/actions", () => ({ saveDateHours: vi.fn(async () => ({ ok: true })) }));

const { sourceLabel, appliedBlock } = await import("./schedule-calendar");

describe("sourceLabel", () => {
  it("maps every DaySource to an 'Applies now' label", () => {
    expect(sourceLabel("day")).toBe("Applies now: this-day");
    expect(sourceLabel("week")).toBe("Applies now: week schedule");
    expect(sourceLabel("month")).toBe("Applies now: month schedule");
    expect(sourceLabel("weekly")).toBe("Applies now: recurring weekly");
    expect(sourceLabel("none")).toBe("Applies now: closed");
  });
});

const block = (over: Partial<ScheduleBlock>): ScheduleBlock => ({
  id: "11111111-1111-1111-1111-111111111111",
  scope: "week",
  start_date: "2026-12-07",
  end_date: "2026-12-13",
  label: null,
  created_at: "2026-12-01T00:00:00.000Z",
  days: [{ on_date: "2026-12-08", is_closed: false, windows: [{ start_time: "09:00", end_time: "12:00" }] }],
  ...over,
});

describe("appliedBlock", () => {
  it("returns null when no covering block has an explicit entry for the date", () => {
    expect(appliedBlock("2026-12-09", "week", [block({})])).toBeNull(); // covering, no entry -> fall-through
    expect(appliedBlock("2026-12-08", "month", [block({})])).toBeNull(); // wrong scope
  });

  it("returns the winning covering block that has an entry for the date", () => {
    const b = block({ label: "Conference" });
    expect(appliedBlock("2026-12-08", "week", [b])).toBe(b);
  });

  it("applies the narrower->newer->id tiebreak among same-scope blocks", () => {
    const wider = block({ id: "a", start_date: "2026-12-07", end_date: "2026-12-13" });
    // narrower can't be a valid persisted week block, but the comparator only needs span; construct manually.
    const narrow = { ...block({ id: "b" }), start_date: "2026-12-08", end_date: "2026-12-08" };
    expect(appliedBlock("2026-12-08", "week", [wider, narrow])?.id).toBe("b");
  });
});
