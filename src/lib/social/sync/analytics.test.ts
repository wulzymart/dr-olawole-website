import { expect, it, vi } from "vitest";
import { resetEngagementAdapters } from "../adapters/registry";
import type { EngagementAdapter, MetricSnapshot } from "../adapters/types";
import {
  adapterFor,
  analyticsDue,
  bucketFor,
  syncAccountFollowers,
  syncTargetAnalytics,
  upsertAnalytics,
  type AnalyticsTarget,
} from "./analytics";

vi.mock("server-only", () => ({}));

it("refreshes a published target at most every six hours", () => {
  const now = "2026-12-08T12:00:00.000Z";
  expect(analyticsDue({ providerPostId: "p1", lastCapturedAt: null }, now)).toBe(true);
  expect(analyticsDue({ providerPostId: "p1", lastCapturedAt: "2026-12-08T09:00:00.000Z" }, now)).toBe(false);
  expect(analyticsDue({ providerPostId: "p1", lastCapturedAt: "2026-12-08T05:00:00.000Z" }, now)).toBe(true);
  expect(analyticsDue({ providerPostId: null, lastCapturedAt: null }, now)).toBe(false);
});

it("resolves a direct engagement adapter without a prior publish run", () => {
  resetEngagementAdapters();
  expect(adapterFor("direct", "x")).not.toBeNull();
});

it("buckets by the site's local day", () => {
  expect(bucketFor("2026-12-01T23:30:00Z", "Africa/Lagos")).toBe("2026-12-02");
  expect(bucketFor("2026-12-01T10:00:00Z", "America/New_York")).toBe("2026-12-01");
});

it("keeps a target fresh for six hours after the real capture instant", () => {
  const captured = { providerPostId: "p1", lastCapturedAt: "2026-12-08T05:30:00.000Z" };
  expect(analyticsDue(captured, "2026-12-08T06:00:00.000Z")).toBe(false);
  expect(analyticsDue(captured, "2026-12-08T11:29:59.000Z")).toBe(false);
  expect(analyticsDue(captured, "2026-12-08T11:30:00.000Z")).toBe(true);
});

const NOW = "2026-12-08T12:00:00.000Z";

function target(id: string, extra: Partial<AnalyticsTarget> = {}): AnalyticsTarget {
  return {
    id,
    platform: "x",
    kind: "post",
    provider: "composio",
    providerPostId: `p-${id}`,
    publishedAt: "2026-12-08T08:00:00.000Z",
    lastCapturedAt: null,
    ...extra,
  };
}

function engagement(analytics: EngagementAdapter["analytics"]): EngagementAdapter {
  return { analytics, inboxKinds: () => [], listInbox: async () => [] };
}

it("refreshes due targets into the site-local bucket with their kind", async () => {
  const upserts: { id: string; bucket: string; metrics: MetricSnapshot }[] = [];
  const results: { providerPostId: string; publishedAt: string; kind: string }[] = [];

  const outcome = await syncTargetAnalytics(10, {
    listTargets: async (limit) => {
      expect(limit).toBe(10);
      return [target("t1")];
    },
    adapterFor: () =>
      engagement(async (result, kind) => {
        results.push({ ...result, kind });
        return { likes: 3, impressions: 10 };
      }),
    upsert: async (id, bucket, metrics) => {
      upserts.push({ id, bucket, metrics });
    },
    timezone: async () => "Africa/Lagos",
    now: () => new Date("2026-12-08T23:30:00.000Z"),
    recordFailure: () => {},
  });

  expect(outcome).toEqual({ refreshed: 1, skipped: 0 });
  expect(results).toEqual([{
    providerPostId: "p-t1",
    publishedAt: "2026-12-08T08:00:00.000Z",
    kind: "post",
  }]);
  expect(upserts).toEqual([{ id: "t1", bucket: "2026-12-09", metrics: { likes: 3, impressions: 10 } }]);
});

it("skips targets that are not due or have no engagement adapter", async () => {
  const upsert = vi.fn();
  const outcome = await syncTargetAnalytics(5, {
    listTargets: async () => [
      target("fresh", { lastCapturedAt: "2026-12-08T10:00:00.000Z" }),
      target("unsupported", { platform: "linkedin" }),
    ],
    adapterFor: (_provider, platform) =>
      platform === "x" ? engagement(async () => ({ likes: 1 })) : null,
    upsert,
    timezone: async () => "UTC",
    now: () => new Date(NOW),
    recordFailure: () => {},
  });

  expect(outcome).toEqual({ refreshed: 0, skipped: 2 });
  expect(upsert).not.toHaveBeenCalled();
});

it("records a failure without aborting the rest of the batch", async () => {
  const failures: string[] = [];
  const upserted: string[] = [];

  const outcome = await syncTargetAnalytics(5, {
    listTargets: async () => [target("bad"), target("good")],
    adapterFor: () =>
      engagement(async (result) => {
        if (result.providerPostId === "p-bad") throw new Error("rate limited");
        return { likes: 1 };
      }),
    upsert: async (id) => {
      upserted.push(id);
    },
    timezone: async () => "UTC",
    now: () => new Date(NOW),
    recordFailure: (id) => {
      failures.push(id);
    },
  });

  expect(outcome).toEqual({ refreshed: 1, skipped: 1 });
  expect(failures).toEqual(["bad"]);
  expect(upserted).toEqual(["good"]);
});

it("stores account followers once per day from the account-level tool", async () => {
  const upserts: { id: string; bucket: string; metrics: MetricSnapshot }[] = [];
  const accountAnalytics = vi.fn<NonNullable<EngagementAdapter["accountAnalytics"]>>(
    async () => ({ followers: 1200 }),
  );

  const count = await syncAccountFollowers({
    listAccounts: async () => [
      { id: "a1", platform: "instagram", provider: "composio", externalId: "ig-1", lastBucket: null },
      { id: "a2", platform: "instagram", provider: "composio", externalId: null, lastBucket: null },
      { id: "a3", platform: "linkedin", provider: "composio", externalId: "li-1", lastBucket: null },
    ],
    adapterFor: (_provider, platform) =>
      platform === "instagram" ? { ...engagement(vi.fn()), accountAnalytics } : null,
    upsert: async (id, bucket, metrics) => {
      upserts.push({ id, bucket, metrics });
    },
    timezone: async () => "Africa/Lagos",
    now: () => new Date("2026-12-08T23:30:00.000Z"),
    recordFailure: () => {},
  });

  expect(count).toBe(1);
  expect(accountAnalytics).toHaveBeenCalledTimes(1);
  expect(accountAnalytics).toHaveBeenCalledWith({
    providerPostId: "ig-1",
    publishedAt: "2026-12-08T23:30:00.000Z",
  });
  expect(upserts).toEqual([{ id: "a1", bucket: "2026-12-09", metrics: { followers: 1200 } }]);
});

it("makes no provider call for a platform without an account-level mapping", async () => {
  const accountAnalytics = vi.fn();
  const upsert = vi.fn();

  const count = await syncAccountFollowers({
    listAccounts: async () => [
      { id: "a1", platform: "linkedin", provider: "composio", externalId: "li-1", lastBucket: null },
    ],
    adapterFor: () => ({ ...engagement(vi.fn()), accountAnalytics }),
    upsert,
    timezone: async () => "Africa/Lagos",
    now: () => new Date("2026-12-08T23:30:00.000Z"),
    recordFailure: () => {},
  });

  expect(count).toBe(0);
  expect(accountAnalytics).not.toHaveBeenCalled();
  expect(upsert).not.toHaveBeenCalled();
});

it("skips an account that already has today's bucket", async () => {
  const accountAnalytics = vi.fn(async () => ({ followers: 5 }));
  const upsert = vi.fn();

  const count = await syncAccountFollowers({
    listAccounts: async () => [
      { id: "a1", platform: "instagram", provider: "composio", externalId: "ig-1", lastBucket: "2026-12-09" },
      { id: "a2", platform: "instagram", provider: "composio", externalId: "ig-2", lastBucket: "2026-12-08" },
    ],
    adapterFor: () => ({ ...engagement(vi.fn()), accountAnalytics }),
    upsert,
    timezone: async () => "Africa/Lagos",
    now: () => new Date("2026-12-08T23:30:00.000Z"),
    recordFailure: () => {},
  });

  expect(count).toBe(1);
  expect(accountAnalytics).toHaveBeenCalledTimes(1);
  expect(upsert).toHaveBeenCalledTimes(1);
  expect(upsert).toHaveBeenCalledWith("a2", "2026-12-09", { followers: 5 });
});

it("stores only numeric metrics for one target and bucket", async () => {
  const rows: Record<string, unknown>[] = [];
  const conflicts: Record<string, unknown>[] = [];
  const db = {
    insert: () => ({
      values: (row: Record<string, unknown>) => ({
        onConflictDoUpdate: async (options: Record<string, unknown>) => {
          rows.push(row);
          conflicts.push(options);
        },
      }),
    }),
  };

  await upsertAnalytics("t1", "2026-12-08", { likes: 2, reach: undefined, comments: Number.NaN }, db as never);

  expect(rows[0]).toMatchObject({
    target_id: "t1",
    bucket: "2026-12-08",
    metrics: { likes: 2 },
    captured_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
  });
  expect(conflicts[0]).toMatchObject({
    set: { metrics: { likes: 2 }, captured_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) },
  });
});
