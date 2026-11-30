/** Initialize the personal dashboard account when a Node.js server starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;

  try {
    const { ensureDefaultAdmin } = await import("@/lib/auth-bootstrap");
    const result = await ensureDefaultAdmin();
    if (!result.ok) console.error("Default administrator bootstrap failed:", result.reason);
  } catch {
    console.error("Default administrator bootstrap failed: database-error");
  }
}
