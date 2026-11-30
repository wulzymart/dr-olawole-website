import { DateTime } from "luxon";

export const QUARTER_STEPS = [0, 15, 30, 45];

const HHMM_GRID = /^([01]\d|2[0-3]):(00|15|30|45)$/;

/** True when "HH:mm" is on the :00/:15/:30/:45 grid. */
export function isGridHHMM(v: string): boolean {
  return HHMM_GRID.test(v);
}

/** True when an ISO timestamp lands on the grid in the given zone, with zero seconds. */
export function isGridZoned(iso: string, zone: string): boolean {
  const dt = DateTime.fromISO(iso, { setZone: true }).setZone(zone);
  if (!dt.isValid) return false;
  return QUARTER_STEPS.includes(dt.minute) && dt.second === 0 && dt.millisecond === 0;
}

/** Returns an error message, or null when the window is valid. */
export function validateWindow(start: string, end: string): string | null {
  if (!isGridHHMM(start) || !isGridHHMM(end)) return "Use quarter-hour times like 16:45.";
  if (end <= start) return "Each period must end after it starts.";
  return null;
}

/** Validates a day's windows: each on-grid, ordered, non-overlapping. Touching boundaries are allowed. */
export function validateWindows(windows: { start_time: string; end_time: string }[]): string | null {
  const sorted = [...windows].sort((a, b) => a.start_time.localeCompare(b.start_time));
  for (const w of sorted) {
    const err = validateWindow(w.start_time, w.end_time);
    if (err) return err;
  }
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].start_time < sorted[i - 1].end_time) return "Periods on the same day cannot overlap.";
  }
  return null;
}
