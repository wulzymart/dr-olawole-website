import { describe, expect, it } from "vitest";

import {
  applyToAll,
  monthRange,
  toDaysPayload,
  weekRange,
  type ScheduleDayState,
} from "./schedule-block-editor-helpers";

/* ------------------------------------------------------------------ */
/* weekRange                                                           */
/* ------------------------------------------------------------------ */
describe("weekRange", () => {
  const MON_SUN = [
    "2026-12-07",
    "2026-12-08",
    "2026-12-09",
    "2026-12-10",
    "2026-12-11",
    "2026-12-12",
    "2026-12-13",
  ];

  it("returns seven consecutive dates for a Monday", () => {
    expect(weekRange("2026-12-07")).toEqual(MON_SUN);
  });

  it("snaps a midweek date back to Monday", () => {
    expect(weekRange("2026-12-10")).toEqual(MON_SUN); // Thursday
    expect(weekRange("2026-12-11")).toEqual(MON_SUN); // Friday
  });

  it("snaps a Sunday back to the Monday that starts its week", () => {
    expect(weekRange("2026-12-13")).toEqual(MON_SUN); // Sunday
  });

  it("snaps a Saturday back to Monday", () => {
    expect(weekRange("2026-12-12")).toEqual(MON_SUN);
  });

  it("handles weeks spanning a year boundary", () => {
    // Sunday 2027-01-03 closes the ISO week starting Monday 2026-12-28.
    expect(weekRange("2027-01-03")).toEqual([
      "2026-12-28",
      "2026-12-29",
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
      "2027-01-03",
    ]);
    expect(weekRange("2026-12-31")[0]).toBe("2026-12-28"); // Thursday
  });

  it("returns an empty list for invalid input", () => {
    expect(weekRange("")).toEqual([]);
    expect(weekRange("nope")).toEqual([]);
    expect(weekRange("2026-13-01")).toEqual([]);
    expect(weekRange("2026-02-30")).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* monthRange                                                          */
/* ------------------------------------------------------------------ */
describe("monthRange", () => {
  it("returns every date in a 31-day month from a YYYY-MM value", () => {
    const days = monthRange("2026-12");
    expect(days).toHaveLength(31);
    expect(days[0]).toBe("2026-12-01");
    expect(days[30]).toBe("2026-12-31");
  });

  it("derives the 1st and last day from a month", () => {
    const days = monthRange("2026-02");
    expect(days[0]).toBe("2026-02-01");
    expect(days[days.length - 1]).toBe("2026-02-28");
    expect(days).toHaveLength(28);
  });

  it("includes February 29 in leap years", () => {
    const days = monthRange("2024-02");
    expect(days).toHaveLength(29);
    expect(days[days.length - 1]).toBe("2024-02-29");
  });

  it("accepts any date inside the month", () => {
    expect(monthRange("2026-12-15")).toEqual(monthRange("2026-12"));
    expect(monthRange("2026-12-01")).toEqual(monthRange("2026-12"));
    expect(monthRange("2026-12-31")).toEqual(monthRange("2026-12"));
  });

  it("returns consecutive dates", () => {
    const days = monthRange("2026-11");
    expect(days).toHaveLength(30);
    for (let i = 1; i < days.length; i++) {
      expect(days[i] > days[i - 1]).toBe(true);
    }
  });

  it("returns an empty list for invalid input", () => {
    expect(monthRange("")).toEqual([]);
    expect(monthRange("nope")).toEqual([]);
    expect(monthRange("2026-13")).toEqual([]);
    expect(monthRange("2026-00")).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* applyToAll                                                          */
/* ------------------------------------------------------------------ */
describe("applyToAll", () => {
  const days: ScheduleDayState[] = [
    { on_date: "2026-12-07", status: "unset", windows: [] },
    { on_date: "2026-12-08", status: "closed", windows: [], note: "Offsite" },
    { on_date: "2026-12-09", status: "open", windows: [{ start_time: "08:00", end_time: "10:00" }] },
  ];

  it("applies the same open hours to every day", () => {
    const windows = [{ start_time: "09:00", end_time: "12:00" }];
    const out = applyToAll(days, { status: "open", windows });
    expect(out).toHaveLength(3);
    for (const d of out) {
      expect(d.status).toBe("open");
      expect(d.windows).toEqual(windows);
    }
  });

  it("applies explicit closed to every day", () => {
    const out = applyToAll(days, { status: "closed", windows: [] });
    expect(out.every((d) => d.status === "closed" && d.windows.length === 0)).toBe(true);
  });

  it("keeps on_date stable and preserves per-day notes", () => {
    const out = applyToAll(days, { status: "open", windows: [{ start_time: "09:00", end_time: "17:00" }] });
    expect(out.map((d) => d.on_date)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09"]);
    expect(out[1].note).toBe("Offsite");
  });

  it("does not mutate inputs and deep-copies windows per day", () => {
    const template = { status: "open" as const, windows: [{ start_time: "09:00", end_time: "17:00" }] };
    const out = applyToAll(days, template);
    out[0].windows[0].start_time = "00:00";
    expect(template.windows[0].start_time).toBe("09:00");
    expect(out[1].windows[0].start_time).toBe("09:00");
    expect(days[0].status).toBe("unset");
  });
});

/* ------------------------------------------------------------------ */
/* toDaysPayload                                                       */
/* ------------------------------------------------------------------ */
describe("toDaysPayload", () => {
  it("omits unset days (fall-through)", () => {
    const days: ScheduleDayState[] = [
      { on_date: "2026-12-07", status: "unset", windows: [{ start_time: "09:00", end_time: "10:00" }] },
      { on_date: "2026-12-08", status: "closed", windows: [] },
    ];
    expect(toDaysPayload(days)).toEqual([{ on_date: "2026-12-08", is_closed: true, windows: [], note: null }]);
  });

  it("emits explicit closed days with no windows", () => {
    expect(
      toDaysPayload([{ on_date: "2026-12-07", status: "closed", windows: [{ start_time: "09:00", end_time: "10:00" }] }]),
    ).toEqual([{ on_date: "2026-12-07", is_closed: true, windows: [], note: null }]);
  });

  it("emits open days with sorted windows", () => {
    const out = toDaysPayload([
      {
        on_date: "2026-12-07",
        status: "open",
        windows: [
          { start_time: "14:00", end_time: "16:00" },
          { start_time: "09:00", end_time: "12:00" },
        ],
      },
    ]);
    expect(out).toEqual([
      {
        on_date: "2026-12-07",
        is_closed: false,
        windows: [
          { start_time: "09:00", end_time: "12:00" },
          { start_time: "14:00", end_time: "16:00" },
        ],
        note: null,
      },
    ]);
  });

  it("normalizes HH:mm:ss times to HH:mm and drops incomplete windows", () => {
    const out = toDaysPayload([
      {
        on_date: "2026-12-07",
        status: "open",
        windows: [
          { start_time: "09:00:00", end_time: "12:00:00" },
          { start_time: "", end_time: "12:00" },
          { start_time: "13:00", end_time: "" },
        ],
      },
    ]);
    expect(out[0].windows).toEqual([{ start_time: "09:00", end_time: "12:00" }]);
  });

  it("omits open days with no usable windows", () => {
    expect(
      toDaysPayload([
        { on_date: "2026-12-07", status: "open", windows: [] },
        { on_date: "2026-12-08", status: "open", windows: [{ start_time: "", end_time: "" }] },
      ]),
    ).toEqual([]);
  });

  it("carries an admin-only note through, never to patients", () => {
    const out = toDaysPayload([
      { on_date: "2026-12-07", status: "closed", windows: [], note: "Public holiday" },
    ]);
    expect(out[0].note).toBe("Public holiday");
  });

  it("returns an empty payload when nothing is set", () => {
    expect(toDaysPayload([])).toEqual([]);
  });
});
