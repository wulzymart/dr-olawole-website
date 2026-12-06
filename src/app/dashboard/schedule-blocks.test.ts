import { beforeEach, describe, expect, it, vi } from "vitest";

import { querySql } from "@/lib/db/test-query";
import { scheduleBlockDays, scheduleBlocks } from "@/lib/db/schema";

// ---- mocks (mirroring grid-guard.test.ts) --------------------------------
const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/booking/core", () => ({
  loadSettings: () => Promise.resolve({ site: { timezone: "Africa/Lagos" }, priv: {} }),
}));

// A recorded-transaction db double. `existing` seeds schedule_blocks rows.
type Event = { kind: "execute" | "select" | "update" | "insert" | "delete"; table?: unknown; arg?: unknown };
function makeDb(existing: unknown[] = [], updateReturning: unknown[] = [{ id: "11111111-1111-4111-8111-111111111111" }]) {
  const events: Event[] = [];
  const tx = {
    execute: vi.fn(async (q: unknown) => { events.push({ kind: "execute", arg: q }); return {}; }),
    select: vi.fn(() => ({ from: vi.fn(async () => existing) })),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((patch: Record<string, unknown>) => ({
        where: vi.fn(() => {
          events.push({ kind: "update", table, arg: patch });
          const done = Promise.resolve(undefined);
          return Object.assign(done, { returning: vi.fn(async () => updateReturning) });
        }),
      })),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((rows: unknown) => {
        events.push({ kind: "insert", table, arg: rows });
        const done = Promise.resolve(undefined);
        return Object.assign(done, { returning: vi.fn(async () => [{ id: "00000000-0000-4000-8000-0000000000ff" }]) });
      }),
    })),
    delete: vi.fn((table: unknown) => ({ where: vi.fn(async () => { events.push({ kind: "delete", table }); return {}; }) })),
  };
  const transaction = vi.fn(async (run: (t: typeof tx) => unknown) => run(tx));
  const dbDelete = vi.fn((table: unknown) => ({ where: vi.fn(async () => { events.push({ kind: "delete", table }); return {}; }) }));
  return { tx, transaction, dbDelete, events };
}

const holder = vi.hoisted(() => ({ db: null as null | ReturnType<typeof makeDb> }));
vi.mock("@/lib/db", () => ({ getDb: () => ({ transaction: (r: (t: unknown) => unknown) => holder.db!.transaction(r as never), delete: (t: unknown) => holder.db!.dbDelete(t) }) }));

const { saveScheduleBlock, deleteScheduleBlock } = await import("./actions");

// ---- fixtures ------------------------------------------------------------
const BLOCK_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

function validWeek(overrides: Record<string, unknown> = {}) {
  return {
    scope: "week",
    start_date: "2026-12-07", // Monday
    end_date: "2026-12-13", // Sunday
    label: "Holiday hours",
    days: [{ on_date: "2026-12-07", is_closed: false, windows: [{ start_time: "09:00", end_time: "12:00" }] }],
    ...overrides,
  };
}

function nineWindows() {
  // 9 non-overlapping quarter-hour windows on the grid.
  return Array.from({ length: 9 }, (_, i) => {
    const startMin = 9 * 60 + i * 15;
    const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    return { start_time: fmt(startMin), end_time: fmt(startMin + 15) };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue({ user: { id: "admin" } });
  holder.db = makeDb();
});

// ---- validation rejections ----------------------------------------------
describe("saveScheduleBlock validation", () => {
  it("rejects off-grid times without touching the database", async () => {
    const r = await saveScheduleBlock(validWeek({ days: [{ on_date: "2026-12-07", is_closed: false, windows: [{ start_time: "09:07", end_time: "12:00" }] }] }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects a window whose end is not after its start", async () => {
    const r = await saveScheduleBlock(validWeek({ days: [{ on_date: "2026-12-07", is_closed: false, windows: [{ start_time: "12:00", end_time: "09:00" }] }] }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects a window with end equal to start", async () => {
    const r = await saveScheduleBlock(validWeek({ days: [{ on_date: "2026-12-07", is_closed: false, windows: [{ start_time: "09:00", end_time: "09:00" }] }] }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects in-day overlap", async () => {
    const r = await saveScheduleBlock(validWeek({
      days: [{ on_date: "2026-12-07", is_closed: false, windows: [{ start_time: "09:00", end_time: "12:00" }, { start_time: "11:00", end_time: "13:00" }] }],
    }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects on_date outside the block range", async () => {
    const r = await saveScheduleBlock(validWeek({ days: [{ on_date: "2027-01-01", is_closed: false, windows: [{ start_time: "09:00", end_time: "12:00" }] }] }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects a closed day that also has windows", async () => {
    const r = await saveScheduleBlock(validWeek({ days: [{ on_date: "2026-12-07", is_closed: true, windows: [{ start_time: "09:00", end_time: "12:00" }] }] }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects more than 8 windows on a day", async () => {
    const r = await saveScheduleBlock(validWeek({ days: [{ on_date: "2026-12-07", is_closed: false, windows: nineWindows() }] }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects a bad week range (not Monday..Sunday)", async () => {
    const r = await saveScheduleBlock(validWeek({ start_date: "2026-12-08", end_date: "2026-12-14", days: [] }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects a bad week range (length not 7 days)", async () => {
    const r = await saveScheduleBlock(validWeek({ end_date: "2026-12-14", days: [] }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects a bad month range (not 1st..last)", async () => {
    const r = await saveScheduleBlock(validWeek({ scope: "month", start_date: "2026-12-02", end_date: "2026-12-31", days: [] }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects a bad month range (end not last day of month)", async () => {
    const r = await saveScheduleBlock(validWeek({ scope: "month", start_date: "2026-12-01", end_date: "2026-12-30", days: [] }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects an end_date before start_date", async () => {
    const r = await saveScheduleBlock(validWeek({ scope: "month", start_date: "2026-12-01", end_date: "2026-11-30", days: [] }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects a label longer than 160 characters", async () => {
    const r = await saveScheduleBlock(validWeek({ label: "x".repeat(161) }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects a day note longer than 160 characters", async () => {
    const r = await saveScheduleBlock(validWeek({ days: [{ on_date: "2026-12-07", is_closed: true, windows: [], note: "x".repeat(161) }] }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("rejects an unknown scope", async () => {
    const r = await saveScheduleBlock(validWeek({ scope: "year" }));
    expect(r.ok).toBe(false);
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });
});

// ---- same-scope overlap --------------------------------------------------
describe("saveScheduleBlock overlap", () => {
  it("rejects same-scope overlap with an existing block", async () => {
    holder.db = makeDb([{ id: OTHER_ID, scope: "week", start_date: "2026-12-07", end_date: "2026-12-13" }]);
    const r = await saveScheduleBlock(validWeek());
    expect(r.ok).toBe(false);
    // nothing written
    expect(holder.db!.events.some((e) => e.kind === "insert" || e.kind === "update" || e.kind === "delete")).toBe(false);
  });

  it("allows overlap across different scopes", async () => {
    holder.db = makeDb([{ id: OTHER_ID, scope: "month", start_date: "2026-12-01", end_date: "2026-12-31" }]);
    const r = await saveScheduleBlock(validWeek());
    expect(r.ok).toBe(true);
  });

  it("does not count the block being edited as overlapping itself", async () => {
    holder.db = makeDb([{ id: BLOCK_ID, scope: "week", start_date: "2026-12-07", end_date: "2026-12-13" }]);
    const r = await saveScheduleBlock(validWeek({ id: BLOCK_ID }));
    expect(r.ok).toBe(true);
  });
});

// ---- auth ----------------------------------------------------------------
describe("saveScheduleBlock auth", () => {
  it("rejects unauthenticated callers", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("redirect"));
    await expect(saveScheduleBlock(validWeek())).rejects.toThrow();
    expect(holder.db!.transaction).not.toHaveBeenCalled();
  });

  it("calls requireAdmin", async () => {
    await saveScheduleBlock(validWeek());
    expect(mocks.requireAdmin).toHaveBeenCalled();
  });
});

// ---- atomicity -----------------------------------------------------------
describe("saveScheduleBlock atomicity", () => {
  it("runs a single transaction, takes the advisory lock, deletes then reinserts days", async () => {
    const r = await saveScheduleBlock(validWeek({
      days: [
        { on_date: "2026-12-07", is_closed: false, windows: [{ start_time: "09:00", end_time: "12:00" }, { start_time: "13:00", end_time: "17:00" }] },
        { on_date: "2026-12-08", is_closed: true, windows: [], note: "closed" },
      ],
    }));
    expect(r.ok).toBe(true);
    const db = holder.db!;
    expect(db.transaction).toHaveBeenCalledTimes(1);

    // advisory lock taken first, inside the transaction
    const exec = db.tx.execute.mock.calls.map((c) => querySql(c[0] as never).sql);
    expect(exec.some((s) => s.includes("pg_advisory_xact_lock") && s.includes("hashtextextended") && s.includes("schedule blocks"))).toBe(true);
    expect(querySql(db.tx.execute.mock.calls[0][0] as never).sql).toContain("hashtextextended('schedule blocks',0)");

    // block inserted, then days deleted, then days + windows reinserted
    const kinds = db.events.filter((e) => e.kind !== "execute").map((e) => e.kind);
    const insertedBlock = db.events.findIndex((e) => e.kind === "insert" && e.table === scheduleBlocks);
    const deletedDays = db.events.findIndex((e) => e.kind === "delete" && e.table === scheduleBlockDays);
    const insertedDay = db.events.findIndex((e) => e.kind === "insert" && e.table === scheduleBlockDays);
    expect(insertedBlock).toBeGreaterThanOrEqual(0);
    expect(deletedDays).toBeGreaterThan(insertedBlock);
    expect(insertedDay).toBeGreaterThan(deletedDays);
    expect(kinds.filter((k) => k === "delete")).toHaveLength(1);
    // revalidate
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard/schedule");
  });

  it("deletes schedule_block_days for the block (windows cascade) and reinserts days + windows", async () => {
    await saveScheduleBlock(validWeek());
    const db = holder.db!;
    expect(db.events.some((e) => e.kind === "delete" && e.table === scheduleBlockDays)).toBe(true);
    expect(db.events.some((e) => e.kind === "insert" && e.table === scheduleBlockDays)).toBe(true);
  });

  it("sets updated_at = now() on update and does not insert a new block", async () => {
    const r = await saveScheduleBlock(validWeek({ id: BLOCK_ID }));
    expect(r.ok).toBe(true);
    const db = holder.db!;
    const upd = db.events.find((e) => e.kind === "update" && e.table === scheduleBlocks);
    expect(upd).toBeTruthy();
    const patch = (upd!.arg ?? {}) as Record<string, unknown>;
    expect(querySql(patch.updated_at as never).sql).toContain("now()");
    expect(db.events.some((e) => e.kind === "insert" && e.table === scheduleBlocks)).toBe(false);
  });

  it("persists admin-only label and per-day note", async () => {
    await saveScheduleBlock(validWeek({ days: [{ on_date: "2026-12-07", is_closed: true, windows: [], note: "staff meeting" }] }));
    const db = holder.db!;
    const blockInsert = db.events.find((e) => e.kind === "insert" && e.table === scheduleBlocks);
    expect((blockInsert!.arg as Record<string, unknown>).label).toBe("Holiday hours");
    const dayInsert = db.events.find((e) => e.kind === "insert" && e.table === scheduleBlockDays);
    expect((dayInsert!.arg as Record<string, unknown>).note).toBe("staff meeting");
  });

  // Finding 1: update on a valid uuid that isn't present must not silently no-op.
  it("rejects update on a nonexistent id without inserts/deletes", async () => {
    holder.db = makeDb([], []); // no existing block; update returns empty
    const r = await saveScheduleBlock(validWeek({ id: BLOCK_ID, days: [] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("Could not save that schedule.");
    const db = holder.db!;
    expect(db.events.some((e) => e.kind === "insert" || e.kind === "delete")).toBe(false);
    expect(db.events.some((e) => e.kind === "insert" && e.table === scheduleBlocks)).toBe(false);
    expect(db.events.some((e) => e.kind === "delete" && e.table === scheduleBlockDays)).toBe(false);
  });

  // Finding 2: revalidatePath + ok are after the try/catch; called only on success.
  it("calls revalidatePath on success", async () => {
    const r = await saveScheduleBlock(validWeek());
    expect(r.ok).toBe(true);
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard/schedule");
  });

  it("does not call revalidatePath on failure", async () => {
    holder.db!.transaction.mockRejectedValueOnce(new Error("db"));
    const r = await saveScheduleBlock(validWeek());
    expect(r.ok).toBe(false);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("returns ok after revalidatePath", async () => {
    const order: string[] = [];
    mocks.revalidatePath.mockImplementation(() => { order.push("revalidatePath"); });
    const r = await saveScheduleBlock(validWeek());
    order.push("resolved");
    expect(r.ok).toBe(true);
    expect(order).toEqual(["revalidatePath", "resolved"]);
  });
});

// ---- delete --------------------------------------------------------------
describe("deleteScheduleBlock", () => {
  it("deletes the block (days + windows cascade), revalidates, requires admin", async () => {
    const r = await deleteScheduleBlock(BLOCK_ID);
    expect(r.ok).toBe(true);
    const db = holder.db!;
    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(db.dbDelete).toHaveBeenCalledTimes(1);
    expect(db.dbDelete.mock.calls[0][0]).toBe(scheduleBlocks);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard/schedule");
  });

  it("rejects unauthenticated callers", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("redirect"));
    await expect(deleteScheduleBlock(BLOCK_ID)).rejects.toThrow();
    expect(holder.db!.dbDelete).not.toHaveBeenCalled();
  });

  it("does not call revalidatePath on failure", async () => {
    holder.db!.dbDelete.mockRejectedValueOnce(new Error("db"));
    const r = await deleteScheduleBlock(BLOCK_ID);
    expect(r.ok).toBe(false);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
