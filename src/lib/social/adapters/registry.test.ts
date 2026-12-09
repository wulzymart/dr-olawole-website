import { beforeEach, expect, it } from "vitest";
import {
  getAdapter,
  getEngagementAdapter,
  registerAdapter,
  registerEngagementAdapter,
  resetAdapters,
  resetEngagementAdapters,
} from "./registry";
import type { EngagementAdapter, PublishAdapter } from "./types";

const adapter: PublishAdapter = {
  provider: "composio",
  supports: () => true,
  publish: async () => ({ providerPostId: "1", publishedAt: "2026-12-07T10:00:00.000Z" }),
};

beforeEach(() => {
  resetAdapters();
  resetEngagementAdapters();
});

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

it("returns an engagement adapter only when one is registered", () => {
  registerAdapter("composio:*", adapter); // adapter implements no engagement methods
  expect(getEngagementAdapter("composio", "x")).toBeNull();
  const engagement: EngagementAdapter = {
    analytics: async (_result, _kind) => ({ likes: 1 }),
    inboxKinds: () => ["comment"],
    listInbox: async () => [],
  };
  registerEngagementAdapter("composio:*", engagement);
  expect(getEngagementAdapter("composio", "x")).toBe(engagement);
});

it("prefers a platform-specific engagement adapter over the provider wildcard", () => {
  const wildcard: EngagementAdapter = {
    analytics: async (_result, _kind) => ({}),
    inboxKinds: () => [],
    listInbox: async () => [],
  };
  const specific: EngagementAdapter = { ...wildcard, inboxKinds: () => ["dm"] };
  registerEngagementAdapter("composio:*", wildcard);
  registerEngagementAdapter("composio:x", specific);
  expect(getEngagementAdapter("composio", "x")).toBe(specific);
  expect(getEngagementAdapter("composio", "instagram")).toBe(wildcard);
});
