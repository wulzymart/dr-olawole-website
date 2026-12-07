import { DateTime } from "luxon";
import { nextSlot, type Occupied, type Slot } from "./queue";
import type { Platform, PostStatus, TargetStatus } from "./types";

/** The calendar layouts. Day and list share the grouped day list. */
export type CalendarView = "month" | "week" | "day" | "list";

/** The minimum shape the day grouping needs. */
export interface DayPost {
  id: string;
  scheduled_at: string | null;
}

/** One target as the calendar renders it. */
export interface CalendarTarget {
  id: string;
  platform: Platform;
  accountId: string | null;
  status: TargetStatus;
  scheduled_at: string | null;
  error: string | null;
}

/** One post as the calendar renders it, with every target it fans out to. */
export interface CalendarPost {
  id: string;
  title: string;
  body: string;
  status: PostStatus;
  scheduled_at: string | null;
  targets: CalendarTarget[];
}

/**
 * Buckets posts under their local day (`YYYY-MM-DD`) in the given zone.
 * Unscheduled and unparsable times are skipped; insertion order is kept.
 */
export function groupPostsByDay(posts: DayPost[], timezone: string): Record<string, { id: string }[]> {
  const days: Record<string, { id: string }[]> = {};
  for (const post of posts) {
    if (!post.scheduled_at) continue;
    const local = DateTime.fromISO(post.scheduled_at, { zone: "utc" }).setZone(timezone);
    const day = local.isValid ? local.toISODate() : null;
    if (!day) continue;
    (days[day] ??= []).push({ id: post.id });
  }
  return days;
}

/**
 * The posts with no scheduled time. The day and list views show them in their
 * own "Unscheduled" section instead of letting them disappear.
 */
export function unscheduledPosts<T extends DayPost>(posts: T[]): T[] {
  return posts.filter((post) => !post.scheduled_at);
}

/**
 * The local start and end of the range a view shows. Day is one local day;
 * week and month both start on Monday, matching the grid in the calendar
 * component.
 */
export function visibleRange(anchor: string, view: CalendarView, timezone: string): { from: DateTime; to: DateTime } {
  const day = DateTime.fromISO(anchor, { zone: timezone }).startOf("day");
  if (view === "day") return { from: day, to: day.endOf("day") };
  if (view === "week") return { from: day.startOf("week"), to: day.endOf("week") };
  return { from: day.startOf("month"), to: day.endOf("month") };
}

/**
 * The UTC instant a target gets when its post is dropped on `day`.
 * The local time of day is kept unless the queue has a free slot on that
 * day at or after it, in which case the post snaps into the slot.
 */
export function dropTime(
  target: { platform: Platform; accountId: string | null; scheduled_at: string | null },
  day: string,
  timezone: string,
  slots: Slot[] = [],
  occupied: Occupied[] = [],
): string {
  const dayStart = DateTime.fromISO(day, { zone: timezone }).startOf("day");
  const original = target.scheduled_at ? DateTime.fromISO(target.scheduled_at, { zone: timezone }) : null;
  const anchor = original?.isValid
    ? dayStart.set({ hour: original.hour, minute: original.minute })
    : dayStart.set({ hour: 9, minute: 0 });

  const slot = nextSlot(slots, occupied, anchor, target.platform, target.accountId);
  const snapped = slot ? DateTime.fromISO(slot, { zone: timezone }) : null;
  const at = snapped?.isValid && snapped.hasSame(dayStart, "day") ? snapped : anchor;
  return at.toUTC().toISO({ suppressMilliseconds: true })!;
}

export interface DayQueueSlot {
  time: string;
  platform: Platform | null;
  used: number;
  capacity: number;
}

/** The active queue slots that fall on one local day, with their occupancy. */
export function queueForDay(slots: Slot[], occupied: Occupied[], day: string, timezone: string): DayQueueSlot[] {
  const weekday = DateTime.fromISO(day, { zone: timezone }).weekday;
  return slots
    .filter((slot) => slot.active && slot.weekday === weekday)
    .sort((a, b) => a.time.localeCompare(b.time))
    .map((slot) => {
      const used = occupied.filter((entry) => {
        const at = DateTime.fromISO(entry.at, { zone: "utc" }).setZone(timezone);
        return at.isValid
          && at.toISODate() === day
          && at.toFormat("HH:mm") === slot.time
          && (slot.platform === null || entry.platform === slot.platform)
          && (slot.accountId === null || entry.accountId === slot.accountId);
      }).length;
      return { time: slot.time, platform: slot.platform, used, capacity: slot.capacity };
    });
}
