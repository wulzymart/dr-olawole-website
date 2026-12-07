import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { providerUsage } from "@/lib/db/schema";

/** The `YYYY-MM-01` period a call made at `date` counts against. */
export function usagePeriod(date: Date): string {
  return `${date.toISOString().slice(0, 7)}-01`;
}

/** Counts one or more provider calls against the current month, atomically. */
export async function recordProviderCall(
  provider: string,
  calls = 1,
  deps: { db?: unknown; now?: Date } = {},
): Promise<void> {
  const db = (deps.db ?? getDb()) as ReturnType<typeof getDb>;
  await db.insert(providerUsage)
    .values({ provider, period_start: usagePeriod(deps.now ?? new Date()), calls })
    .onConflictDoUpdate({
      target: [providerUsage.provider, providerUsage.period_start],
      set: { calls: sql`${providerUsage.calls} + ${calls}` },
    });
}
