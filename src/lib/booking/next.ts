import "server-only";
import { DateTime } from "luxon";
import { availableSlots, openNow } from "./core";
import type { Service } from "@/lib/types";

export type NextAvailable =
  | { kind: "now" }
  | { kind: "slot"; day: string; time: string; zone: string; iso: string; serviceSlug: string };

/**
 * What the home page shows: "Available now" while today's schedule is open,
 * otherwise the earliest open time across all consultation types.
 */
export async function nextAvailable(services: Service[], tz: string): Promise<NextAvailable | null> {
  try {
    if (!services.length) return null;
    if (await openNow(tz)) return { kind: "now" };
    const shortest = [...services].sort((a, b) => a.duration_minutes - b.duration_minutes)[0];
    const from = DateTime.now().setZone(tz).toFormat("yyyy-MM-dd");
    const to = DateTime.now().setZone(tz).plus({ days: 21 }).toFormat("yyyy-MM-dd");
    const slots = await availableSlots(shortest, from, to);
    const first = Object.keys(slots).sort()[0];
    if (!first) return null;
    const dt = DateTime.fromISO(slots[first][0]).setZone(tz);
    const today = DateTime.now().setZone(tz).startOf("day");
    const diff = dt.startOf("day").diff(today, "days").days;
    const day = diff === 0 ? "Today" : diff === 1 ? "Tomorrow" : dt.toFormat("cccc d LLL");
    return {
      kind: "slot",
      day,
      time: dt.toFormat("h:mm a"),
      zone: dt.offsetNameShort ?? "",
      iso: dt.toUTC().toISO()!,
      serviceSlug: shortest.slug,
    };
  } catch {
    return null;
  }
}
