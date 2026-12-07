import { beforeEach, expect, it } from "vitest";
import { getAdapter, registerAdapter, resetAdapters } from "./registry";
import type { PublishAdapter } from "./types";

const adapter: PublishAdapter = {
  provider: "composio",
  supports: () => true,
  publish: async () => ({ providerPostId: "1", publishedAt: "2026-12-07T10:00:00.000Z" }),
};

beforeEach(resetAdapters);

it("prefers a platform-specific adapter over the provider wildcard", () => {
  registerAdapter("composio:*", adapter);
  expect(getAdapter("composio", "x")).toBe(adapter);
  const direct = { ...adapter, provider: "direct" as const };
  registerAdapter("direct:x", direct);
  expect(getAdapter("direct", "x")).toBe(direct);
});

it("throws a clear error when nothing is registered", () => {
  expect(() => getAdapter("direct", "youtube")).toThrow("No publish adapter registered for direct:youtube.");
});
