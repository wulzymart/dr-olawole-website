/**
 * Fixed reminder schedule: 24 hours, 1 hour, and 2 minutes before the
 * start. The dashboard no longer takes custom hours (`saveNotifications`
 * always writes this set); the cron follows this constant, never the DB
 * value, so legacy custom rows cannot change patient-facing behaviour.
 */
export const REMINDER_OFFSETS = [24, 1, 1 / 30];

/**
 * The smallest reminder window that has been reached and not yet sent.
 * Past appointments never qualify, so a late-created row cannot fire.
 */
export function dueReminder(hoursLeft: number, sent: Record<string, string>): number | undefined {
  if (!Number.isFinite(hoursLeft) || hoursLeft < 0) return undefined;
  return [...REMINDER_OFFSETS].sort((a, b) => a - b).find((h) => hoursLeft <= h && !sent[String(h)]);
}

/**
 * Records the fired window plus every coarser window the booking already
 * passed, so a late-confirmed booking can never fire an older reminder
 * after a tighter one was due.
 */
export function markRemindersSent(
  sent: Record<string, string>,
  due: number,
  hoursLeft: number,
  nowIso: string,
): Record<string, string> {
  const marks = { ...sent };
  for (const h of REMINDER_OFFSETS) {
    if (h >= due || hoursLeft <= h) marks[String(h)] = marks[String(h)] ?? nowIso;
  }
  return marks;
}
