/** Drizzle wraps PostgreSQL errors with the driver error as its cause. */
export function postgresCode(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  while (typeof error === "object" && error !== null && !seen.has(error)) {
    if ("code" in error && typeof error.code === "string" && /^[0-9A-Z]{5}$/.test(error.code)) {
      return error.code;
    }
    seen.add(error);
    error = "cause" in error ? error.cause : undefined;
  }
}
