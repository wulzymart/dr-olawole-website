const WINDOW_MS = 60_000;

type Bucket = { windowStart: number; count: number };

export type RateLimitResult = { ok: true } | { ok: false; retryAfter: number };

// Intentionally process-local: this deployment has one admin and one server, so
// an in-memory fixed window is enough. A multi-instance deploy needs a shared,
// database-backed limiter instead.
const buckets = new Map<string, Bucket>();

/**
 * Counts one hit against `key` in a fixed one-minute window.
 * On rejection `retryAfter` is the number of seconds until the window resets.
 */
export function rateLimit(key: string, limit: number, now: number = Date.now()): RateLimitResult {
  const windowStart = Math.floor(now / WINDOW_MS) * WINDOW_MS;
  const bucket = buckets.get(key);
  if (!bucket || bucket.windowStart !== windowStart) {
    buckets.set(key, { windowStart, count: 1 });
    return { ok: true };
  }
  if (bucket.count >= limit) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((windowStart + WINDOW_MS - now) / 1000)) };
  }
  bucket.count += 1;
  return { ok: true };
}

/** Publish actions are the expensive ones, so they get their own tight budget. */
export const PUBLISH_LIMIT = 10;

/**
 * Counts one publish action against a key's budget. Publish and cancel share
 * it on every surface (REST and MCP), since both move targets through the
 * worker.
 */
export function consumePublishBudget(keyId: string, now: number = Date.now()): RateLimitResult {
  return rateLimit(`publish:${keyId}`, PUBLISH_LIMIT, now);
}

/** Clears every counter; meant for tests. */
export function resetRateLimits(): void {
  buckets.clear();
}
