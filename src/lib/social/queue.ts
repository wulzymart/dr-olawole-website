import { DateTime } from "luxon";
import { z } from "zod";
import { PLATFORMS, type Platform } from "./types";

export interface Slot {
  weekday: number;
  time: string;
  platform: Platform | null;
  accountId: string | null;
  capacity: number;
  active: boolean;
}

export interface Occupied {
  at: string;
  platform: Platform;
  accountId: string | null;
}

export const slotInput = z.object({
  weekday: z.number().int().min(1).max(7),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  platform: z.enum(PLATFORMS).nullable().default(null),
  accountId: z.uuid().nullable().default(null),
  capacity: z.number().int().min(1).max(10).default(1),
  active: z.boolean().default(true),
});

export const slotsInput = z.array(slotInput).max(50);

const WEEKS_AHEAD = 8;

function matchesFilters(slot: Slot, platform: Platform, accountId: string | null): boolean {
  return (slot.platform === null || slot.platform === platform)
    && (slot.accountId === null || slot.accountId === accountId);
}

export function nextSlot(
  slots: Slot[],
  occupied: Occupied[],
  from: DateTime,
  platform: Platform,
  accountId: string | null,
): string | null {
  const startOfToday = from.startOf("day");
  const occupiedAt = occupied
    .map((entry) => DateTime.fromISO(entry.at, { zone: "utc" }).toMillis())
    .filter((millis) => Number.isFinite(millis));

  for (const slot of slots) {
    if (!slot.active || !matchesFilters(slot, platform, accountId)) continue;
    const [hour, minute] = slot.time.split(":").map(Number);

    for (let day = 0; day < WEEKS_AHEAD * 7; day += 1) {
      const date = startOfToday.plus({ days: day }).set({ hour, minute, second: 0, millisecond: 0 });
      if (date.weekday !== slot.weekday || date.toMillis() < from.toMillis()) continue;
      const taken = occupiedAt.filter((millis) => millis === date.toMillis()).length;
      if (taken < slot.capacity) {
        return date.toUTC().toISO({ suppressMilliseconds: true });
      }
    }
  }

  return null;
}
