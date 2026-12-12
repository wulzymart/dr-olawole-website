/**
 * Runs once when a Next.js server instance starts. In production this starts
 * the in-process maintenance loop (booking holds, reminders, calendar retries)
 * so the app does not depend on an undeclared external scheduler.
 * MAINTENANCE_CRON=off leaves scheduling to an external cron.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NODE_ENV !== "production" || process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.MAINTENANCE_CRON === "off") return;
  const { startMaintenanceCron } = await import("./lib/maintenance-cron");
  startMaintenanceCron();
}
