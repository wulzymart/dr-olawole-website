import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { INBOX_WINDOW_KEY } from "@/lib/social/sync/cadence";
import { INBOX_LAST_RUN_KEY, SYNC_LAST_RUN_KEY } from "@/lib/social/sync/last-run";

const { syncTargetAnalytics, syncAccountFollowers, syncInbox, syncExternalPosts } = vi.hoisted(() => ({
  syncTargetAnalytics: vi.fn(async () => ({ refreshed: 2, skipped: 1 })),
  syncAccountFollowers: vi.fn(async () => 3),
  syncInbox: vi.fn(async () => ({ fetched: 4, inserted: 3, updated: 1 })),
  syncExternalPosts: vi.fn(async () => ({ fetched: 2, stored: 2 })),
}));
vi.mock("@/lib/social/sync/analytics", () => ({ syncTargetAnalytics, syncAccountFollowers }));
vi.mock("@/lib/social/sync/history", () => ({ syncExternalPosts }));
vi.mock("@/lib/social/sync/inbox", () => ({ syncInbox }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/booking/core", () => ({ loadSettings: async () => ({ site: { timezone: "UTC" } }) }));

const { deliverDue } = vi.hoisted(() => ({
  deliverDue: vi.fn(async () => ({ delivered: 1, failed: 0, retried: 0 })),
}));
vi.mock("@/lib/social/webhooks/dispatch", () => ({ deliverDue }));

const state = vi.hoisted(() => ({
  calls: 0,
  writes: [] as { key: string; value: string }[],
  config: [] as { key: string; value: string }[],
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: (fields: Record<string, unknown>) => ({
      from: () => ({
        where: async () => ("calls" in fields ? [{ calls: state.calls }] : state.config),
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
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-08T08:00:00.000Z"));
  vi.stubEnv("CRON_SECRET", "s3cret");
  state.calls = 0;
  state.writes = [];
  state.config = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("requires the cron secret", async () => {
  const { GET } = await import("./route");
  expect((await GET(request())).status).toBe(401);
  expect((await GET(request("wrong"))).status).toBe(401);
  expect(syncTargetAnalytics).not.toHaveBeenCalled();
});

it("runs the syncs and records the last run and the inbox run", async () => {
  const { GET } = await import("./route");
  const response = await GET(request("s3cret"));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    analytics: { refreshed: 2, skipped: 1 },
    external: { fetched: 2, stored: 2 },
    inbox: { fetched: 4, inserted: 3, updated: 1 },
    followers: 3,
    skipped: false,
  });
  expect(syncTargetAnalytics).toHaveBeenCalledTimes(1);
  expect(syncExternalPosts).toHaveBeenCalledTimes(1);
  expect(syncAccountFollowers).toHaveBeenCalledTimes(1);
  expect(syncInbox).toHaveBeenCalledTimes(1);
  expect(deliverDue).toHaveBeenCalledTimes(1);
  expect(state.writes).toEqual([
    { key: SYNC_LAST_RUN_KEY, value: expect.any(String) },
    { key: INBOX_LAST_RUN_KEY, value: expect.any(String) },
  ]);
});

it("still delivers webhooks and records the run when the budget is spent", async () => {
  state.calls = 9500;
  const { GET } = await import("./route");
  const response = await GET(request("s3cret"));

  expect(await response.json()).toEqual({ analytics: null, external: null, inbox: null, followers: 0, skipped: true });
  expect(syncTargetAnalytics).not.toHaveBeenCalled();
  expect(syncExternalPosts).not.toHaveBeenCalled();
  expect(syncAccountFollowers).not.toHaveBeenCalled();
  expect(syncInbox).not.toHaveBeenCalled();
  expect(deliverDue).toHaveBeenCalledTimes(1);
  expect(state.writes).toEqual([{ key: SYNC_LAST_RUN_KEY, value: expect.any(String) }]);
});

it("does not read the inbox outside the active window", async () => {
  vi.setSystemTime(new Date("2026-12-08T23:00:00.000Z"));
  const { GET } = await import("./route");
  const response = await GET(request("s3cret"));

  expect(await response.json()).toMatchObject({ inbox: null, skipped: false });
  expect(syncInbox).not.toHaveBeenCalled();
  expect(state.writes).toEqual([{ key: SYNC_LAST_RUN_KEY, value: expect.any(String) }]);
});

it("waits between inbox runs and runs again after the interval", async () => {
  state.config = [{ key: INBOX_LAST_RUN_KEY, value: "2026-12-08T07:30:00.000Z" }];
  const { GET } = await import("./route");

  expect(await (await GET(request("s3cret"))).json()).toMatchObject({ inbox: null });
  expect(syncInbox).not.toHaveBeenCalled();

  state.config = [{ key: INBOX_LAST_RUN_KEY, value: "2026-12-08T06:59:00.000Z" }];
  expect(await (await GET(request("s3cret"))).json()).toMatchObject({
    inbox: { fetched: 4, inserted: 3, updated: 1 },
  });
  expect(syncInbox).toHaveBeenCalledTimes(1);
});

it("reads the window from app_config", async () => {
  state.config = [{ key: INBOX_WINDOW_KEY, value: '{"startHour":9,"endHour":22,"minMinutesBetweenRuns":60}' }];
  const { GET } = await import("./route");
  const response = await GET(request("s3cret"));

  expect(await response.json()).toMatchObject({ inbox: null });
  expect(syncInbox).not.toHaveBeenCalled();
});

it("keeps syncing when the external history sync fails", async () => {
  syncExternalPosts.mockRejectedValueOnce(new Error("rate limited"));
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const { GET } = await import("./route");
  const response = await GET(request("s3cret"));

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ external: null, skipped: false });
  expect(syncAccountFollowers).toHaveBeenCalledTimes(1);
  expect(syncInbox).toHaveBeenCalledTimes(1);
  logged.mockRestore();
});
