import { describe, expect, it } from "vitest";
import { isGridHHMM, isGridZoned, validateWindow, validateWindows } from "./grid";

describe("quarter-hour grid", () => {
  it("accepts on-grid times", () => {
    expect(isGridHHMM("16:45")).toBe(true);
    expect(isGridHHMM("12:30")).toBe(true);
    expect(isGridHHMM("09:00")).toBe(true);
  });

  it("rejects off-grid times", () => {
    expect(isGridHHMM("16:47")).toBe(false);
    expect(isGridHHMM("12:20")).toBe(false);
    expect(isGridHHMM("9:00")).toBe(false);
  });

  it("validates a window", () => {
    expect(validateWindow("16:45", "19:30")).toBeNull();
    expect(validateWindow("16:47", "19:30")).toMatch(/quarter-hour/);
    expect(validateWindow("19:30", "16:45")).toMatch(/after/);
  });

  it("validates a day of windows", () => {
    expect(validateWindows([{ start_time: "10:00", end_time: "12:30" }, { start_time: "16:15", end_time: "20:00" }])).toBeNull();
    expect(validateWindows([{ start_time: "10:00", end_time: "12:30" }, { start_time: "12:15", end_time: "13:00" }])).toMatch(/overlap/);
  });

  it("allows touching boundaries and empty days", () => {
    expect(validateWindows([])).toBeNull();
    expect(validateWindows([{ start_time: "18:00", end_time: "18:00" }])).toMatch(/after/);
    expect(validateWindows([{ start_time: "10:00", end_time: "12:30" }, { start_time: "12:30", end_time: "13:00" }])).toBeNull();
  });

  it("checks zoned timestamps on the grid", () => {
    expect(isGridZoned("2026-12-02T16:45:00+01:00", "Africa/Lagos")).toBe(true);
    expect(isGridZoned("2026-12-02T16:47:00+01:00", "Africa/Lagos")).toBe(false);
  });
});
