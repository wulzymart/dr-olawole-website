import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { runWorker, syncFeeds } = vi.hoisted(() => ({
  runWorker: vi.fn(async () => ({ claimed: 0, published: 0, retried: 0, failed: 0 })),
  syncFeeds: vi.fn(async () => ({ feeds: 1, drafts: 2 })),
}));
vi.mock("@/lib/social/worker", () => ({ runWorker }));
vi.mock("@/lib/social/rss/sync", () => ({ syncFeeds }));
vi.mock("server-only", () => ({}));

beforeEach(() => {
  runWorker.mockClear();
  syncFeeds.mockClear();
  syncFeeds.mockResolvedValue({ feeds: 1, drafts: 2 });
});

afterEach(() => vi.unstubAllEnvs());

it("requires the cron secret", async () => {
  vi.stubEnv("CRON_SECRET", "s3cret");
  const { GET } = await import("./route");
  expect((await GET(new Request("http://localhost/api/cron/social"))).status).toBe(401);
  expect(runWorker).not.toHaveBeenCalled();
  expect(syncFeeds).not.toHaveBeenCalled();
  expect((await GET(new Request("http://localhost/api/cron/social", { headers: { authorization: "Bearer s3cret" } }))).status).toBe(200);
  expect(runWorker).toHaveBeenCalledTimes(1);
  expect(syncFeeds).toHaveBeenCalledTimes(1);
});

it("publishes first, then polls feeds and reports both results", async () => {
  vi.stubEnv("CRON_SECRET", "s3cret");
  const { GET } = await import("./route");

  const response = await GET(new Request("http://localhost/api/cron/social", { headers: { authorization: "Bearer s3cret" } }));

  expect(await response.json()).toEqual({
    claimed: 0,
    published: 0,
    retried: 0,
    failed: 0,
    feeds: { feeds: 1, drafts: 2 },
  });
  expect(runWorker.mock.invocationCallOrder[0]).toBeLessThan(syncFeeds.mock.invocationCallOrder[0]);
});

it("still answers with the publish result when the feed poll fails", async () => {
  vi.stubEnv("CRON_SECRET", "s3cret");
  syncFeeds.mockRejectedValueOnce(new Error("feed down"));
  const { GET } = await import("./route");

  const response = await GET(new Request("http://localhost/api/cron/social", { headers: { authorization: "Bearer s3cret" } }));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    claimed: 0,
    published: 0,
    retried: 0,
    failed: 0,
    feeds: null,
  });
});
