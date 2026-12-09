/**
 * How much of the monthly provider quota is left for sync work. The last
 * fifth is reserved for publishing: at 80% syncs still run but may only do
 * so while the budget lasts, and at 95% they stop entirely.
 */
export function providerBudget(calls: number, limit = 10_000): "ok" | "warn" | "stop-sync" {
  if (limit <= 0) return "stop-sync";
  const used = calls / limit;
  if (used >= 0.95) return "stop-sync";
  if (used >= 0.8) return "warn";
  return "ok";
}
