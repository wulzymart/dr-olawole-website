import { describe, expect, it } from "vitest";
import { getTableName, type Table } from "drizzle-orm";

import type { getDb } from "@/lib/db";
import { stubRows } from "@/lib/db/test-query";
import { querySql } from "@/lib/db/test-query";

import type { ScheduleBlock, ScheduleWindow } from "./slots";
import {
  blocksOverlap,
  blockTiebreakCmp,
  loadScheduleBlocks,
  validateBlockDays,
  validateBlockRange,
  type BlockDayInput,
} from "./schedule-blocks";

/* ------------------------------------------------------------------ */
/* validateBlockRange                                                  */
/* ------------------------------------------------------------------ */

const MON = "2026-12-07"; // ISO weekday 1
const SUN = "2026-12-13"; // start + 6

describe("validateBlockRange", () => {
  describe("week", () => {
    it("accepts a Monday-to-Sunday week exactly 7 days long", () => {
      expect(validateBlockRange("week", MON, SUN)).toBeNull();
    });

    it("accepts a week spanning a year boundary", () => {
      expect(validateBlockRange("week", "2026-12-28", "2027-01-03")).toBeNull(); // Mon -> Sun
    });

    it("rejects a start that is not a Monday (ISO weekday 1)", () => {
      expect(validateBlockRange("week", "2026-12-08", "2026-12-14")).not.toBeNull(); // Tuesday
      expect(validateBlockRange("week", "2026-12-06", "2026-12-12")).not.toBeNull(); // Sunday
    });

    it("rejects an end that is not start + 6", () => {
      expect(validateBlockRange("week", MON, "2026-12-12")).not.toBeNull(); // 6 days
      expect(validateBlockRange("week", MON, "2026-12-14")).not.toBeNull(); // 8 days
      expect(validateBlockRange("week", MON, MON)).not.toBeNull(); // 1 day
    });

    it("rejects end before start", () => {
      expect(validateBlockRange("week", MON, "2026-12-06")).not.toBeNull();
    });
  });

  describe("month", () => {
    it("accepts the 1st through the last day of the month", () => {
      expect(validateBlockRange("month", "2026-12-01", "2026-12-31")).toBeNull();
    });

    it("accepts short months", () => {
      expect(validateBlockRange("month", "2026-02-01", "2026-02-28")).toBeNull(); // 2026 not leap
    });

    it("accepts February 29 in a leap year", () => {
      expect(validateBlockRange("month", "2024-02-01", "2024-02-29")).toBeNull();
    });

    it("accepts January", () => {
      expect(validateBlockRange("month", "2026-01-01", "2026-01-31")).toBeNull();
    });

    it("rejects a start that is not the 1st", () => {
      expect(validateBlockRange("month", "2026-12-02", "2026-12-31")).not.toBeNull();
    });

    it("rejects an end that is not the last day of the month", () => {
      expect(validateBlockRange("month", "2026-12-01", "2026-12-30")).not.toBeNull();
      expect(validateBlockRange("month", "2026-02-01", "2026-02-27")).not.toBeNull();
      expect(validateBlockRange("month", "2026-02-01", "2026-03-01")).not.toBeNull(); // spills into next month
    });

    it("rejects end before start", () => {
      expect(validateBlockRange("month", "2026-12-01", "2026-11-30")).not.toBeNull();
    });
  });

  it("rejects invalid dates", () => {
    expect(validateBlockRange("week", "not-a-date", SUN)).not.toBeNull();
    expect(validateBlockRange("week", MON, "not-a-date")).not.toBeNull();
    expect(validateBlockRange("week", "2026-13-07", "2026-13-13")).not.toBeNull(); // month 13
    expect(validateBlockRange("month", "2026-02-30", "2026-02-28")).not.toBeNull(); // Feb 30
    expect(validateBlockRange("month", "2026-12-01", "2026-12-99")).not.toBeNull();
    expect(validateBlockRange("week", "2026-12-7", "2026-12-13")).not.toBeNull(); // unpadded day
    expect(validateBlockRange("week", "", SUN)).not.toBeNull();
  });

  it("returns a string message or null", () => {
    const err = validateBlockRange("week", "2026-12-08", "2026-12-14");
    expect(typeof err).toBe("string");
    expect(err!.length).toBeGreaterThan(0);
    expect(validateBlockRange("week", MON, SUN)).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* validateBlockDays                                                   */
/* ------------------------------------------------------------------ */

const day = (on_date: string, windows: ScheduleWindow[] = [], is_closed = false): BlockDayInput => ({
  on_date,
  is_closed,
  windows,
});

const w = (start_time: string, end_time: string): ScheduleWindow => ({ start_time, end_time });

describe("validateBlockDays", () => {
  it("accepts an empty list", () => {
    expect(validateBlockDays([], MON, SUN)).toBeNull();
  });

  it("accepts days inside the range with on-grid windows", () => {
    expect(
      validateBlockDays(
        [day(MON, [w("09:00", "12:00"), w("13:00", "17:00")]), day("2026-12-09", [], true), day(SUN)],
        MON,
        SUN,
      ),
    ).toBeNull();
  });

  it("accepts touching boundaries", () => {
    expect(validateBlockDays([day(MON, [w("09:00", "10:00"), w("10:00", "11:00")])], MON, SUN)).toBeNull();
  });

  it("accepts boundary dates", () => {
    expect(validateBlockDays([day(MON, [w("09:00", "10:00")]), day(SUN, [w("09:00", "10:00")])], MON, SUN)).toBeNull();
  });

  it("rejects on_date outside the range", () => {
    expect(validateBlockDays([day("2026-12-06", [w("09:00", "10:00")])], MON, SUN)).not.toBeNull(); // before
    expect(validateBlockDays([day("2026-12-14", [w("09:00", "10:00")])], MON, SUN)).not.toBeNull(); // after
  });

  it("rejects invalid on_date", () => {
    expect(validateBlockDays([day("nope", [w("09:00", "10:00")])], MON, SUN)).not.toBeNull();
    expect(validateBlockDays([day("2026-02-30", [w("09:00", "10:00")])], MON, SUN)).not.toBeNull();
  });

  it("rejects off-grid times", () => {
    expect(validateBlockDays([day(MON, [w("09:07", "10:00")])], MON, SUN)).not.toBeNull();
    expect(validateBlockDays([day(MON, [w("09:00", "10:07")])], MON, SUN)).not.toBeNull();
    expect(validateBlockDays([day(MON, [w("9:00", "10:00")])], MON, SUN)).not.toBeNull();
  });

  it("rejects a window that does not end after it starts", () => {
    expect(validateBlockDays([day(MON, [w("10:00", "10:00")])], MON, SUN)).not.toBeNull();
    expect(validateBlockDays([day(MON, [w("10:00", "09:00")])], MON, SUN)).not.toBeNull();
  });

  it("rejects in-day overlap", () => {
    expect(validateBlockDays([day(MON, [w("09:00", "11:00"), w("10:00", "12:00")])], MON, SUN)).not.toBeNull();
    expect(validateBlockDays([day(MON, [w("09:00", "11:00"), w("09:30", "10:30")])], MON, SUN)).not.toBeNull();
  });

  it("rejects more than 8 windows on a day", () => {
    const nine: ScheduleWindow[] = Array.from({ length: 9 }, (_, i) => {
      const start = 9 * 60 + i * 15;
      const hh = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      return w(hh(start), hh(start + 15));
    });
    expect(validateBlockDays([day(MON, nine)], MON, SUN)).not.toBeNull();
  });

  it("accepts exactly 8 windows on a day", () => {
    const eight: ScheduleWindow[] = Array.from({ length: 8 }, (_, i) => {
      const start = 9 * 60 + i * 15;
      const hh = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      return w(hh(start), hh(start + 15));
    });
    expect(validateBlockDays([day(MON, eight)], MON, SUN)).toBeNull();
  });

  it("rejects a closed day that has windows", () => {
    expect(validateBlockDays([day(MON, [w("09:00", "10:00")], true)], MON, SUN)).not.toBeNull();
  });

  it("accepts a closed day with no windows", () => {
    expect(validateBlockDays([day(MON, [], true)], MON, SUN)).toBeNull();
  });

  it("rejects duplicate dates", () => {
    expect(validateBlockDays([day(MON, [w("09:00", "10:00")]), day(MON, [w("11:00", "12:00")])], MON, SUN)).not.toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* blocksOverlap                                                       */
/* ------------------------------------------------------------------ */

describe("blocksOverlap", () => {
  const existing = [
    { id: "w1", scope: "week", start_date: "2026-12-07", end_date: "2026-12-13" },
    { id: "w2", scope: "week", start_date: "2026-12-14", end_date: "2026-12-20" },
    { id: "m1", scope: "month", start_date: "2026-12-01", end_date: "2026-12-31" },
  ];

  it("detects same-scope overlap", () => {
    expect(blocksOverlap("week", "2026-12-07", "2026-12-13", existing)).toBe(true); // identical
    expect(blocksOverlap("week", "2026-12-10", "2026-12-16", existing)).toBe(true); // partial
    expect(blocksOverlap("month", "2026-12-01", "2026-12-31", existing)).toBe(true);
  });

  it("does not flag non-overlapping ranges", () => {
    expect(blocksOverlap("week", "2026-12-21", "2026-12-27", existing)).toBe(false);
    expect(blocksOverlap("week", "2026-11-30", "2026-12-06", existing)).toBe(false);
    expect(blocksOverlap("month", "2027-01-01", "2027-01-31", existing)).toBe(false);
  });

  it("inclusive boundaries count as overlap", () => {
    expect(blocksOverlap("week", "2026-12-13", "2026-12-19", existing)).toBe(true); // shares end day
    expect(blocksOverlap("week", "2026-12-01", "2026-12-07", existing)).toBe(true); // shares start day
  });

  it("ignores other scopes", () => {
    expect(blocksOverlap("month", "2026-12-07", "2026-12-13", [{ id: "x", scope: "week", start_date: "2026-12-07", end_date: "2026-12-13" }])).toBe(false);
  });

  it("excludes excludeId", () => {
    expect(blocksOverlap("week", MON, SUN, existing)).toBe(true); // w1 overlaps
    expect(blocksOverlap("week", MON, SUN, existing, "w1")).toBe(false); // w1 excluded; w2 does not overlap
    expect(blocksOverlap("month", "2026-12-01", "2026-12-31", existing, "m1")).toBe(false);
  });

  it("returns false with no existing", () => {
    expect(blocksOverlap("week", MON, SUN, [])).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* blockTiebreakCmp                                                    */
/* ------------------------------------------------------------------ */

const block = (overrides: Partial<ScheduleBlock> = {}): ScheduleBlock => ({
  id: "a",
  scope: "week",
  start_date: MON,
  end_date: SUN,
  label: null,
  created_at: "2026-11-01T00:00:00.000Z",
  days: [],
  ...overrides,
});

describe("blockTiebreakCmp", () => {
  it("narrower range first", () => {
    const wide = block({ id: "wide", start_date: "2026-12-01", end_date: "2026-12-31", scope: "month" });
    const narrow = block({ id: "narrow", start_date: MON, end_date: SUN });
    expect(blockTiebreakCmp(narrow, wide)).toBeLessThan(0);
    expect(blockTiebreakCmp(wide, narrow)).toBeGreaterThan(0);
  });

  it("equal span -> most recently created first", () => {
    const older = block({ id: "x", created_at: "2026-11-01T00:00:00.000Z" });
    const newer = block({ id: "y", created_at: "2026-11-05T00:00:00.000Z" });
    expect(blockTiebreakCmp(newer, older)).toBeLessThan(0);
    expect(blockTiebreakCmp(older, newer)).toBeGreaterThan(0);
  });

  it("invalid created_at sorts last", () => {
    const good = block({ id: "x", created_at: "2026-11-01T00:00:00.000Z" });
    const bad = block({ id: "y", created_at: "not-a-date" });
    expect(blockTiebreakCmp(good, bad)).toBeLessThan(0);
    expect(blockTiebreakCmp(bad, good)).toBeGreaterThan(0);
  });

  it("equal span + created -> higher id first", () => {
    const lower = block({ id: "a" });
    const higher = block({ id: "b" });
    expect(blockTiebreakCmp(higher, lower)).toBeLessThan(0);
    expect(blockTiebreakCmp(lower, higher)).toBeGreaterThan(0);
  });

  it("identical blocks compare 0", () => {
    expect(blockTiebreakCmp(block(), block())).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* loadScheduleBlocks                                                  */
/* ------------------------------------------------------------------ */

interface MockTables {
  schedule_blocks?: unknown[];
  schedule_block_days?: unknown[];
  schedule_block_windows?: unknown[];
}

function mockDb(tables: MockTables) {
  const queries: { table: string; where?: string; params?: unknown[] }[] = [];
  const db = {
    select: () => ({
      from: (table: Table) => {
        const name = getTableName(table);
        const query = stubRows(() => {
          if (name === "schedule_blocks") return tables.schedule_blocks ?? [];
          if (name === "schedule_block_days") return tables.schedule_block_days ?? [];
          if (name === "schedule_block_windows") return tables.schedule_block_windows ?? [];
          return [];
        });
        const originalWhere = query.where;
        query.where = ((predicate: never) => {
          const q = querySql(predicate);
          queries.push({ table: name, where: q.sql, params: q.params });
          return originalWhere(predicate);
        }) as typeof query.where;
        queries.push({ table: name });
        return query;
      },
    }),
  };
  return { db: db as unknown as ReturnType<typeof getDb>, queries };
}

const blockRow = (overrides: Record<string, unknown> = {}) => ({
  id: "11111111-1111-4111-8111-111111111111",
  scope: "week",
  start_date: MON,
  end_date: SUN,
  label: null,
  created_at: "2026-11-01T00:00:00.000Z",
  updated_at: "2026-11-01T00:00:00.000Z",
  ...overrides,
});

describe("loadScheduleBlocks", () => {
  it("returns [] when no blocks overlap", async () => {
    const { db } = mockDb({});
    await expect(loadScheduleBlocks(db, "2026-12-01", "2026-12-31")).resolves.toEqual([]);
  });

  it("selects blocks overlapping [from, to] inclusive", async () => {
    const { db } = mockDb({
      schedule_blocks: [
        blockRow({ id: "in", start_date: MON, end_date: SUN }),
        blockRow({ id: "ends-at-from", start_date: "2026-12-01", end_date: "2026-12-07" }),
        blockRow({ id: "starts-at-to", start_date: "2026-12-13", end_date: "2026-12-19" }),
        blockRow({ id: "before", start_date: "2026-11-30", end_date: "2026-12-06" }), // ends day before from
        blockRow({ id: "after", start_date: "2026-12-14", end_date: "2026-12-20" }), // starts day after to
      ],
    });
    const rows = await loadScheduleBlocks(db, MON, SUN);
    expect(rows.map((b) => b.id).sort()).toEqual(["ends-at-from", "in", "starts-at-to"]);
  });

  it("applies overlap predicates in SQL (start_date <= to && end_date >= from)", async () => {
    const { db, queries } = mockDb({ schedule_blocks: [] });
    await loadScheduleBlocks(db, "2026-12-07", "2026-12-13");
    const q = queries.find((x) => x.table === "schedule_blocks" && x.where);
    expect(q).toBeTruthy();
    expect(q!.params).toEqual(expect.arrayContaining(["2026-12-07", "2026-12-13"]));
  });

  it("joins days and windows; normalizes times to HH:mm; maps the ScheduleBlock shape", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const dayId = "22222222-2222-4222-8222-222222222222";
    const { db } = mockDb({
      schedule_blocks: [blockRow({ id, scope: "week", label: "Holiday hours" })],
      schedule_block_days: [
        { id: dayId, block_id: id, on_date: MON, is_closed: false, note: "admin note" },
        { id: "33333333-3333-4333-8333-333333333333", block_id: id, on_date: "2026-12-08", is_closed: true, note: null },
      ],
      schedule_block_windows: [
        { id: "w1", block_day_id: dayId, start_time: "13:00:00", end_time: "17:00:00" },
        { id: "w2", block_day_id: dayId, start_time: "09:00:00", end_time: "12:00:00" },
      ],
    });
    const rows = await loadScheduleBlocks(db, MON, SUN);
    expect(rows).toEqual([
      {
        id,
        scope: "week",
        start_date: MON,
        end_date: SUN,
        label: "Holiday hours",
        created_at: "2026-11-01T00:00:00.000Z",
        days: [
          {
            on_date: MON,
            is_closed: false,
            windows: [
              { start_time: "09:00", end_time: "12:00" },
              { start_time: "13:00", end_time: "17:00" },
            ],
          },
          { on_date: "2026-12-08", is_closed: true, windows: [] },
        ],
      },
    ]);
  });

  it("sorts blocks with blockTiebreakCmp", async () => {
    const { db } = mockDb({
      schedule_blocks: [
        blockRow({ id: "wide", scope: "month", start_date: "2026-12-01", end_date: "2026-12-31" }),
        blockRow({ id: "narrow", start_date: MON, end_date: SUN }),
      ],
    });
    const rows = await loadScheduleBlocks(db, MON, SUN);
    expect(rows.map((b) => b.id)).toEqual(["narrow", "wide"]);
  });

  it("only joins days/windows belonging to returned blocks", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const { db } = mockDb({
      schedule_blocks: [blockRow({ id })],
      schedule_block_days: [
        { id: "d1", block_id: id, on_date: MON, is_closed: false, note: null },
        { id: "dX", block_id: "99999999-9999-4999-8999-999999999999", on_date: MON, is_closed: true, note: null },
      ],
      schedule_block_windows: [{ id: "wX", block_day_id: "dX", start_time: "09:00:00", end_time: "10:00:00" }],
    });
    const rows = await loadScheduleBlocks(db, MON, SUN);
    expect(rows[0].days).toEqual([{ on_date: MON, is_closed: false, windows: [] }]);
  });

  it("closed days carry no windows", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const { db } = mockDb({
      schedule_blocks: [blockRow({ id })],
      schedule_block_days: [{ id: "d1", block_id: id, on_date: MON, is_closed: true, note: null }],
      schedule_block_windows: [],
    });
    const rows = await loadScheduleBlocks(db, MON, SUN);
    expect(rows[0].days).toEqual([{ on_date: MON, is_closed: true, windows: [] }]);
  });
});
