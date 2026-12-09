import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SYNC_LAST_RUN_KEY } from "@/lib/social/sync/last-run";

const { syncTargetAnalytics, syncAccountFollowers, syncInbox } = vi.hoisted(() => ({
  syncTargetAnalytics: vi.fn(async () => ({ refreshed: 2, skipped: 1 })),
  syncAccountFollowers: vi.fn(async () => 3),
  syncInbox: vi.fn(async () => ({ fetched: 4, inserted: 3, updated: 1 })),
}));
vi.mock("@/lib/social/sync/analytics", () => ({ syncTargetAnalytics, syncAccountFollowers }));
vi.mock("@/lib/social/sync/inbox", () => ({ syncInbox }));
vi.mock("server-only", () => ({}));

const { deliverDue } = vi.hoisted(() => ({
  deliverDue: vi.fn(async () => ({ delivered: 1, failed: 0, retried: 0 })),
}));
vi.mock("@/lib/social/webhooks/dispatch", () => ({ deliverDue }));

const state = vi.hoisted(() => ({ calls: 0, writes: [] as { key: string; value: string }[] }));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: async () => [{ calls: state.calls }],
      }),
    }),
    insert: () => ({
      values: (row: { key: string; value: string }) => ({
        onConflictDoUpdate: async () => {
          state.writes.push(row);
        },
      }),
    }),
  }),
}));

const request = (secret?: string) =>
  new Request("http://x/api/cron/social-sync", secret
    ? { headers: { authorization: `Bearer ${secret}` } }
    : undefined);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", "s3cret");
  state.calls = 0;
  state.writes = [];
});

afterEach(() => vi.unstubAllEnvs());

it("requires the cron secret", async () => {
  const { GET } = await import("./route");
  expect((await GET(request())).status).toBe(401);
  expect((await GET(request("wrong"))).status).toBe(401);
  expect(syncTargetAnalytics).not.toHaveBeenCalled();
});

it("runs the syncs and records the last run", async () => {
  const { GET } = await import("./route");
  const response = await GET(request("s3cret"));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    analytics: { refreshed: 2, skipped: 1 },
    inbox: { fetched: 4, inserted: 3, updated: 1 },
    followers: 3,
    skipped: false,
  });
  expect(syncTargetAnalytics).toHaveBeenCalledTimes(1);
  expect(syncAccountFollowers).toHaveBeenCalledTimes(1);
  expect(syncInbox).toHaveBeenCalledTimes(1);
  expect(deliverDue).toHaveBeenCalledTimes(1);
  expect(state.writes).toEqual([{ key: SYNC_LAST_RUN_KEY, value: expect.any(String) }]);
});

it("stops sync work when the budget is spent", async () => {
  state.calls = 9500;
  const { GET } = await import("./route");
  const response = await GET(request("s3cret"));

  expect(await response.json()).toEqual({ analytics: null, inbox: null, followers: 0, skipped: true });
  expect(syncTargetAnalytics).not.toHaveBeenCalled();
  expect(syncAccountFollowers).not.toHaveBeenCalled();
  expect(syncInbox).not.toHaveBeenCalled();
  expect(deliverDue).not.toHaveBeenCalled();
  expect(state.writes).toEqual([]);
});
