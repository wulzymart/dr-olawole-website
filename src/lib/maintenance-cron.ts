import "server-only";
import { runMaintenance } from "./maintenance";

const MINUTE_MS = 60_000;

interface CronGlobal {
  __drMaintenanceCron?: ReturnType<typeof setInterval>;
}

/**
 * Starts the once-a-minute maintenance loop for this server process. The
 * interval is guarded by a global so a hot reload never starts a second one,
 * and unref'd so it never keeps the process alive on its own. Runs only in
 * production from instrumentation.ts; set MAINTENANCE_CRON=off to leave
 * scheduling to an external cron hitting /api/cron/maintenance.
 */
export function startMaintenanceCron(): void {
  const g = globalThis as typeof globalThis & CronGlobal;
  if (g.__drMaintenanceCron) return;
  const tick = () => {
    runMaintenance().catch((error) => {
      console.error("maintenance cron failed", error instanceof Error ? error.message : error);
    });
  };
  const timer = setInterval(tick, MINUTE_MS);
  (timer as unknown as { unref?: () => void }).unref?.();
  g.__drMaintenanceCron = timer;
  console.log("Maintenance cron started (every minute).");
}
