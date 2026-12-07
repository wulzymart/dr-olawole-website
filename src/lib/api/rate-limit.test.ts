import { beforeEach, expect, it } from "vitest";
import { rateLimit, resetRateLimits } from "./rate-limit";

beforeEach(resetRateLimits);

it("allows the limit then reports a retry window", () => {
  const now = Date.parse("2026-12-07T10:00:00Z");
  for (let i = 0; i < 60; i++) expect(rateLimit("k", 60, now).ok).toBe(true);
  expect(rateLimit("k", 60, now)).toMatchObject({ ok: false });
  expect(rateLimit("k", 60, now + 60_001).ok).toBe(true);
});

it("isolates keys", () => {
  const now = Date.now();
  for (let i = 0; i < 60; i++) rateLimit("a", 60, now);
  expect(rateLimit("b", 60, now).ok).toBe(true);
});
