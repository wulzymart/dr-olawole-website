import { beforeEach, describe, expect, it, vi } from "vitest";
import { DateTime } from "luxon";
import { getTableName, type Table } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { stubRows } from "@/lib/db/test-query";
import { availableSlots } from "./core";
import { computeSlots } from "./slots";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

const NOW = DateTime.fromISO("2026-12-03T12:00:00.000Z").toMillis();
vi.spyOn(Date, "now").mockReturnValue(NOW);

const TZ = "Africa/Lagos";
const MON = "2026-12-07"; // ISO weekday 1
const SITE = { id: 1, timezone: TZ };
const PRIV = {
  id: 1,
  buffer_minutes: 0,
  min_notice_hours: 0,
  max_advance_days: 30,
  hold_minutes: 30,
  bank_hold_hours: 12,
  default_meet_url: null,
  phone_instructions: null,
  payments: { paystack: true, flutterwave: false, display_mode: "both" },
  bank_details: {},
  google_calendar: null,
  notify: { email: false, whatsapp: false, reminder_hours: [] },
};
const SERVICE = { duration_minutes: 30 };

const MONDAY_RULES = [{ weekday: 1, start_time: "09:00", end_time: "12:00" }];
const WEEK_BLOCK = {
  id: "11111111-1111-4111-8111-111111111111",
  scope: "week",
  start_date: MON,
  end_date: "2026-12-13",
  label: null,
  created_at: "2026-11-01T00:00:00.000Z",
  updated_at: "2026-11-01T00:00:00.000Z",
};
const BLOCK_DAY_OPEN = {
  id: "22222222-2222-4222-8222-222222222222",
  block_id: WEEK_BLOCK.id,
  on_date: MON,
  is_closed: false,
  note: null,
};
const BLOCK_WINDOW = (start_time: string, end_time: string, overrides: Record<string, unknown> = {}) => ({
  id: `w-${start_time}`,
  block_day_id: BLOCK_DAY_OPEN.id,
  start_time,
  end_time,
  ...overrides,
});

interface Fixture {
  rules?: unknown[];
  exceptions?: unknown[];
  busy?: { start_at: string; end_at: string }[];
  blocks?: unknown[];
  days?: unknown[];
  windows?: unknown[];
}

function mockDb(f: Fixture) {
  const from = (table: Table) => {
    switch (getTableName(table)) {
      case "site_settings": return stubRows(() => [SITE]);
      case "private_settings": return stubRows(() => [PRIV]);
      case "availability_rules": return stubRows(() => f.rules ?? []);
      case "availability_exceptions": return stubRows(() => f.exceptions ?? []);
      case "bookings": return stubRows(() => f.busy ?? []);
      case "schedule_blocks": return stubRows(() => f.blocks ?? []);
      case "schedule_block_days": return stubRows(() => f.days ?? []);
      case "schedule_block_windows": return stubRows(() => f.windows ?? []);
      default: return stubRows(() => []);
    }
  };
  vi.mocked(getDb).mockReturnValue({
    select: () => ({ from }),
    execute: vi.fn().mockResolvedValue({ rows: [{ expired: 0 }] }),
  } as never);
}

const localTimes = (r: Record<string, string[]>, d: string) =>
  (r[d] ?? []).map((iso) => DateTime.fromISO(iso).setZone(TZ).toFormat("HH:mm"));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("availableSlots with schedule blocks", () => {
  it("uses block windows instead of weekly rules (parity with computeSlots)", async () => {
    mockDb({
      rules: MONDAY_RULES,
      blocks: [WEEK_BLOCK],
      days: [BLOCK_DAY_OPEN],
      windows: [BLOCK_WINDOW("14:00:00", "15:00:00")],
    });
    const slots = await availableSlots(SERVICE, MON, MON);
    expect(localTimes(slots, MON)).toEqual(["14:00", "14:15", "14:30"]);

    // Parity: the same layers through computeSlots give the same result.
    const expected = computeSlots({
      tz: TZ,
      rules: MONDAY_RULES,
      exceptions: [],
      blocks: [{
        id: WEEK_BLOCK.id,
        scope: "week",
        start_date: MON,
        end_date: "2026-12-13",
        label: null,
        created_at: "2026-11-01T00:00:00.000Z",
        days: [{ on_date: MON, is_closed: false, windows: [{ start_time: "14:00", end_time: "15:00" }] }],
      }],
      busy: [],
      now: DateTime.now(),
      durationMinutes: 30,
      bufferMinutes: 0,
      minNoticeHours: 0,
      maxAdvanceDays: 30,
      from: MON,
      to: MON,
    });
    expect(slots).toEqual(expected);
  });

  it("lets a day-specific exception win over blocks", async () => {
    mockDb({
      rules: MONDAY_RULES,
      exceptions: [{ on_date: MON, is_closed: false, start_time: "15:00", end_time: "16:00" }],
      blocks: [WEEK_BLOCK],
      days: [BLOCK_DAY_OPEN],
      windows: [BLOCK_WINDOW("14:00:00", "15:00:00")],
    });
    const slots = await availableSlots(SERVICE, MON, MON);
    expect(localTimes(slots, MON)).toEqual(["15:00", "15:15", "15:30"]);
  });

  it("closes the day when the block marks it closed", async () => {
    mockDb({
      rules: MONDAY_RULES,
      blocks: [WEEK_BLOCK],
      days: [{ ...BLOCK_DAY_OPEN, is_closed: true }],
      windows: [],
    });
    const slots = await availableSlots(SERVICE, MON, MON);
    expect(slots[MON]).toBeUndefined();
  });

  it("still removes block slots taken by live bookings (no-double-booking unchanged)", async () => {
    mockDb({
      rules: MONDAY_RULES,
      blocks: [WEEK_BLOCK],
      days: [BLOCK_DAY_OPEN],
      windows: [BLOCK_WINDOW("14:00:00", "15:00:00")],
      // 14:00-14:30 Lagos (UTC+1, no DST).
      busy: [{ start_at: "2026-12-07T13:00:00.000Z", end_at: "2026-12-07T13:30:00.000Z" }],
    });
    const slots = await availableSlots(SERVICE, MON, MON);
    expect(localTimes(slots, MON)).toEqual(["14:30"]);
  });
});
