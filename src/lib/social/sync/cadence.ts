import { DateTime } from "luxon";

/** An inbox polling window in the site's local time. */
export interface InboxWindow {
  /** First local hour the inbox may run (inclusive, 0-23). */
  startHour: number;
  /** Local hour the inbox stops (exclusive, 0-24). */
  endHour: number;
  /** Minimum minutes between two inbox runs inside the window. */
  minMinutesBetweenRuns: number;
}

/** The window used when nothing is stored in app_config. */
export const DEFAULT_INBOX_WINDOW: InboxWindow = {
  startHour: 7,
  endHour: 22,
  minMinutesBetweenRuns: 60,
};

/** The app_config key holding the JSON inbox window. */
export const INBOX_WINDOW_KEY = "social_sync_window";

/** How long history stays fresh before another provider read. */
export const HISTORY_REFRESH_HOURS = 6;

function inWindow(hour: number, window: InboxWindow): boolean {
  // A start after the end is an overnight window, e.g. 22 to 6.
  if (window.startHour <= window.endHour) return hour >= window.startHour && hour < window.endHour;
  return hour >= window.startHour || hour < window.endHour;
}

/**
 * Whether the inbox may be read now: only inside the local active window
 * (site timezone, half-open `[startHour, endHour)`) and at least
 * `minMinutesBetweenRuns` after the stored last run. A missing or invalid
 * last run counts as never run, so the first tick inside the window runs.
 */
export function inboxDue(
  now: string,
  timezone: string,
  window: InboxWindow,
  lastRunAt: string | null,
): boolean {
  const current = DateTime.fromISO(now, { zone: "utc" }).setZone(timezone);
  if (!current.isValid || !inWindow(current.hour, window)) return false;
  if (!lastRunAt) return true;

  const last = DateTime.fromISO(lastRunAt, { zone: "utc" });
  if (!last.isValid) return true;
  return current.diff(last, "minutes").minutes >= window.minMinutesBetweenRuns;
}

/**
 * Whether an account's published history is due for another read. A never
 * fetched account is due; an invalid stored timestamp is treated as stale
 * rather than blocking the read forever.
 */
export function historyDue(lastFetchedAt: string | null, now: string, hours = HISTORY_REFRESH_HOURS): boolean {
  if (!lastFetchedAt) return true;

  const last = DateTime.fromISO(lastFetchedAt, { zone: "utc" });
  const current = DateTime.fromISO(now, { zone: "utc" });
  if (!last.isValid || !current.isValid) return true;
  return current.diff(last, "hours").hours >= hours;
}

/** Reads the stored window JSON, falling back to the default on anything malformed. */
export function parseInboxWindow(raw: string | null | undefined): InboxWindow {
  if (!raw) return DEFAULT_INBOX_WINDOW;
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    const startHour = value?.startHour;
    const endHour = value?.endHour;
    const minMinutesBetweenRuns = value?.minMinutesBetweenRuns;
    if (
      typeof startHour !== "number" || !Number.isInteger(startHour) || startHour < 0 || startHour > 23
      || typeof endHour !== "number" || !Number.isInteger(endHour) || endHour < 0 || endHour > 24
      || typeof minMinutesBetweenRuns !== "number" || !Number.isInteger(minMinutesBetweenRuns) || minMinutesBetweenRuns < 0
    ) {
      return DEFAULT_INBOX_WINDOW;
    }
    return { startHour, endHour, minMinutesBetweenRuns };
  } catch {
    return DEFAULT_INBOX_WINDOW;
  }
}
