import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The component calls these server actions; the smoke test only renders.
vi.mock("@/app/dashboard/actions", () => ({
  saveScheduleBlock: vi.fn(async () => ({ ok: true })),
  deleteScheduleBlock: vi.fn(async () => ({ ok: true })),
}));

const { ScheduleBlockEditor } = await import("./schedule-block-editor");

const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

describe("ScheduleBlockEditor render smoke", () => {
  it("renders a seven-day week editor with accessible controls", () => {
    const html = renderToStaticMarkup(
      createElement(ScheduleBlockEditor, { scope: "week", defaultStartDate: "2026-12-10" }), // Thursday -> snap to Monday
    );
    for (const name of DAY_NAMES) expect(html).toContain(name);
    expect(html).toContain('type="date"');
    expect(html).toContain("2026-12-07"); // snapped Monday week start
    expect(html).toMatch(/aria-label="[^"]*[Mm]onday/);
    expect(html).toContain("Save schedule block");
    // Admin-only; never patient-facing.
    expect(html.toLowerCase()).toContain("only you see");
  });

  it("renders a month editor with a month picker and one row per date in the month", () => {
    const html = renderToStaticMarkup(
      createElement(ScheduleBlockEditor, { scope: "month", defaultStartDate: "2026-02-15" }),
    );
    expect(html).toContain('type="month"');
    expect(html).toContain("2026-02");
    expect(html).toContain("2026-02-01");
    expect(html).toContain("2026-02-28");
    expect(html).not.toContain("2026-02-29");
    expect(html).not.toContain("2026-03-01");
    // 28 day rows for February 2026 (non-leap year).
    expect((html.match(/data-day=/g) ?? []).length).toBe(28);
  });

  it("offers an optional apply-same-hours-to-all control", () => {
    const html = renderToStaticMarkup(
      createElement(ScheduleBlockEditor, { scope: "week", defaultStartDate: "2026-12-07" }),
    );
    expect(html.toLowerCase()).toContain("apply same hours to all");
  });

  it("offers deletion via deleteScheduleBlock only when editing an existing block", () => {
    const fresh = renderToStaticMarkup(
      createElement(ScheduleBlockEditor, { scope: "week", defaultStartDate: "2026-12-07" }),
    );
    expect(fresh).not.toContain("Delete schedule block");

    const editing = renderToStaticMarkup(
      createElement(ScheduleBlockEditor, {
        scope: "week",
        defaultStartDate: "2026-12-07",
        initial: { id: "11111111-1111-4111-8111-111111111111", start_date: "2026-12-07", end_date: "2026-12-13", label: "Holiday" },
      }),
    );
    expect(editing).toContain("Delete schedule block");
    expect(editing).toContain("Holiday");
  });

  it("pre-fills explicit days from existingDays; unset days fall through", () => {
    const html = renderToStaticMarkup(
      createElement(ScheduleBlockEditor, {
        scope: "week",
        defaultStartDate: "2026-12-07",
        existingDays: [
          { on_date: "2026-12-08", is_closed: true, windows: [] },
          { on_date: "2026-12-10", is_closed: false, windows: [{ start_time: "09:00", end_time: "11:00" }] },
        ],
      }),
    );
    expect(html).toContain("09:00");
    expect(html).toContain("11:00");
    expect(html.toLowerCase()).toContain("fall"); // fall-through hint on unset days
  });

  it("shows recurring weekly hours for reference without setting unset days", () => {
    const html = renderToStaticMarkup(
      createElement(ScheduleBlockEditor, {
        scope: "week",
        defaultStartDate: "2026-12-07",
        rules: [{ weekday: 1, start_time: "09:00", end_time: "17:00" }],
      }),
    );
    expect(html).toContain("09:00");
    expect(html).toContain("17:00");
  });
});
