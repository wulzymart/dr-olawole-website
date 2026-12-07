import { expect, it, vi } from "vitest";
import { recordProviderCall, usagePeriod } from "./usage";

vi.mock("server-only", () => ({}));

it("uses the first day of the month as the period", () => {
  expect(usagePeriod(new Date("2026-12-07T10:00:00Z"))).toBe("2026-12-01");
});

it("adds calls to the month's counter", async () => {
  const rows: Record<string, unknown>[] = [];
  const db = { insert: () => ({ values: (row: Record<string, unknown>) => ({ onConflictDoUpdate: async (options: Record<string, unknown>) => { rows.push(row, options); } }) }) };
  await recordProviderCall("composio", 2, { db: db as never, now: new Date("2026-12-07T10:00:00Z") });
  expect(rows[0]).toMatchObject({ provider: "composio", period_start: "2026-12-01", calls: 2 });
});
