import { asc } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { apiJson, readJson } from "@/lib/api/http";
import { getDb } from "@/lib/db";
import { socialScheduleSlots } from "@/lib/db/schema";
import { slotsInput, type Slot } from "@/lib/social/queue";

export const dynamic = "force-dynamic";

const replaceSlotsInput = z.object({ slots: slotsInput });

type SlotRow = typeof socialScheduleSlots.$inferSelect;

function toSlot(row: SlotRow): Slot {
  return {
    weekday: row.weekday,
    time: row.time.slice(0, 5),
    platform: row.platform,
    accountId: row.account_id,
    capacity: row.capacity,
    active: row.active,
  };
}

/** The queue slots, ordered the way the queue runs. */
export function GET(request: Request, _context: RouteContext<"/api/v1/slots">): Promise<Response> {
  return withApiKey(request, "calendar:read", async () => {
    const rows = await getDb().select().from(socialScheduleSlots)
      .orderBy(asc(socialScheduleSlots.weekday), asc(socialScheduleSlots.time));
    return apiJson({ slots: rows.map(toSlot) });
  });
}

/** Replaces the whole queue with the posted slots. */
export function PUT(request: Request, _context: RouteContext<"/api/v1/slots">): Promise<Response> {
  return withApiKey(request, "calendar:write", async (ctx) => {
    const { slots } = await readJson(request, replaceSlotsInput);
    await getDb().transaction(async (tx) => {
      await tx.delete(socialScheduleSlots);
      if (slots.length > 0) {
        await tx.insert(socialScheduleSlots).values(slots.map((slot) => ({
          weekday: slot.weekday,
          time: slot.time,
          platform: slot.platform,
          account_id: slot.accountId,
          capacity: slot.capacity,
          active: slot.active,
        })));
      }
    });
    await audit({
      actor: `api:${ctx.prefix}`,
      action: "slots.replace",
      resource: "social_schedule_slots",
      detail: { count: slots.length },
      ip: ctx.ip,
    });
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  });
}
