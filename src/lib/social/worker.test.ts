import { beforeEach, expect, it, vi } from "vitest";
import { querySql } from "@/lib/db/test-query";
import type { PublishInput } from "./adapters/types";
import { claimDueTargetsSql, runWorker } from "./worker";

vi.mock("server-only", () => ({}));
vi.mock("./posts", () => ({ recomputePostStatus: vi.fn(), recordWorkerRun: vi.fn() }));

const { recycleDue } = vi.hoisted(() => ({ recycleDue: vi.fn(async () => 0) }));
vi.mock("./recycle", () => ({ recycleDue }));

const { enqueueEvent } = vi.hoisted(() => ({ enqueueEvent: vi.fn(async () => 0) }));
vi.mock("@/lib/social/webhooks/dispatch", () => ({ enqueueEvent }));

const { notifyPublishFailure } = vi.hoisted(() => ({ notifyPublishFailure: vi.fn(async () => {}) }));
vi.mock("./notify", () => ({ notifyPublishFailure }));

const db = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("@/lib/db", () => ({ getDb: () => db }));

beforeEach(() => {
  recycleDue.mockClear();
  recycleDue.mockResolvedValue(0);
});

it("claims with skip locked so two workers cannot take the same target", () => {
  const query = querySql(claimDueTargetsSql(20));
  expect(query.sql.toLowerCase()).toContain("for update skip locked");
  expect(query.sql).toContain("'scheduled'");
});

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id, post_id: `p-${id}`, platform: "x", kind: "post", content: "Hello", options: {}, provider: "composio",
  account_id: "a1", provider_post_id: null, attempts: 0, ...extra,
});

it("publishes, retries and fails targets with the right outcome", async () => {
  const events: string[] = [];
  const result = await runWorker({
    claim: async () => [row("a"), row("b"), row("c")],
    adapterFor: (target) => ({
      provider: "composio",
      supports: () => true,
      publish: async () => {
        if (target.id === "b") throw { status: 401, message: "expired" };
        if (target.id === "c") throw { status: 429, message: "slow" };
        return { providerPostId: "remote-a", publishedAt: "2026-12-07T10:00:00.000Z" };
      },
    }),
    mediaFor: async () => [],
    markPublished: async (id) => events.push(`published:${id}`),
    markRetry: async (id) => events.push(`retry:${id}`),
    markFailed: async (id) => events.push(`failed:${id}`),
    expireAccount: async (id) => events.push(`expire:${id}`),
    now: () => new Date("2026-12-07T10:00:00Z"),
  });
  expect(result).toEqual({ claimed: 3, published: 1, retried: 1, failed: 1 });
  expect(events).toEqual(["published:a", "failed:b", "expire:a1", "retry:c"]);
});

it("merges the post link into the publish options", async () => {
  let received: PublishInput | undefined;
  await runWorker({
    claim: async () => [row("a", { link_url: "https://example.com/read", options: { privacy: "public" } })],
    adapterFor: () => ({
      provider: "composio",
      supports: () => true,
      publish: async (input) => {
        received = input;
        return { providerPostId: "remote-a", publishedAt: "2026-12-07T10:00:00.000Z" };
      },
    }),
    mediaFor: async () => [],
    markPublished: vi.fn(), markRetry: vi.fn(), markFailed: vi.fn(), expireAccount: vi.fn(),
  });

  expect(received?.options).toEqual({ privacy: "public", link: "https://example.com/read" });
});

it("emits post.published without letting a webhook failure change the outcome", async () => {
  const returning = vi.fn(async () => [{ postId: "p-a", platform: "x" }]);
  db.update.mockReturnValue({ set: () => ({ where: () => ({ returning }) }) });
  enqueueEvent.mockRejectedValueOnce(new Error("webhooks are down"));

  const result = await runWorker({
    claim: async () => [row("a")],
    adapterFor: () => ({
      provider: "composio",
      supports: () => true,
      publish: async () => ({ providerPostId: "remote-a", publishedAt: "2026-12-07T10:00:00.000Z" }),
    }),
    mediaFor: async () => [],
    markRetry: vi.fn(), markFailed: vi.fn(), expireAccount: vi.fn(),
  });

  expect(result).toEqual({ claimed: 1, published: 1, retried: 0, failed: 0 });
  expect(enqueueEvent).toHaveBeenCalledWith("post.published", {
    postId: "p-a",
    platform: "x",
    providerPostId: "remote-a",
  });
});

it("emits post.failed when a target gives up", async () => {
  const returning = vi.fn(async () => [{ postId: "p-a", platform: "x", title: "Launch" }]);
  db.update.mockReturnValue({ set: () => ({ where: () => ({ returning }) }) });

  await runWorker({
    claim: async () => [row("a")],
    adapterFor: () => ({
      provider: "composio",
      supports: () => true,
      publish: async () => {
        throw { status: 400, message: "bad request" };
      },
    }),
    mediaFor: async () => [],
    markRetry: vi.fn(), expireAccount: vi.fn(),
  });

  expect(enqueueEvent).toHaveBeenCalledWith("post.failed", {
    postId: "p-a",
    platform: "x",
    error: "bad request",
  });
  expect(notifyPublishFailure).toHaveBeenCalledWith({ platform: "x", title: "Launch", error: "bad request" });
});

it("keeps the failed outcome when the owner notification throws", async () => {
  const returning = vi.fn(async () => [{ postId: "p-a", platform: "x", title: "Launch" }]);
  db.update.mockReturnValue({ set: () => ({ where: () => ({ returning }) }) });
  notifyPublishFailure.mockRejectedValueOnce(new Error("email down"));
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

  const result = await runWorker({
    claim: async () => [row("a")],
    adapterFor: () => ({
      provider: "composio",
      supports: () => true,
      publish: async () => {
        throw { status: 400, message: "bad request" };
      },
    }),
    mediaFor: async () => [],
    markRetry: vi.fn(), expireAccount: vi.fn(),
  });

  expect(result).toEqual({ claimed: 1, published: 0, retried: 0, failed: 1 });
  errorSpy.mockRestore();
});

it("never republishes a target that already has a provider id", async () => {
  const publish = vi.fn();
  await runWorker({
    claim: async () => [row("a", { provider_post_id: "remote-a" })],
    adapterFor: () => ({ provider: "composio", supports: () => true, publish }),
    markPublished: vi.fn(), markRetry: vi.fn(), markFailed: vi.fn(), expireAccount: vi.fn(),
  });
  expect(publish).not.toHaveBeenCalled();
});

it("runs the recycle pass after publishing", async () => {
  const publish = vi.fn(async () => ({ providerPostId: "remote-a", publishedAt: "2026-12-07T10:00:00.000Z" }));
  await runWorker({
    claim: async () => [row("a")],
    adapterFor: () => ({ provider: "composio", supports: () => true, publish }),
    mediaFor: async () => [],
    markPublished: vi.fn(), markRetry: vi.fn(), markFailed: vi.fn(), expireAccount: vi.fn(),
  });

  expect(recycleDue).toHaveBeenCalledTimes(1);
  expect(recycleDue.mock.invocationCallOrder[0]).toBeGreaterThan(publish.mock.invocationCallOrder[0]);
});

it("keeps the publish outcome when the recycle pass fails", async () => {
  recycleDue.mockRejectedValueOnce(new Error("db down"));
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

  const result = await runWorker({
    claim: async () => [row("a")],
    adapterFor: () => ({
      provider: "composio",
      supports: () => true,
      publish: async () => ({ providerPostId: "remote-a", publishedAt: "2026-12-07T10:00:00.000Z" }),
    }),
    mediaFor: async () => [],
    markPublished: vi.fn(), markRetry: vi.fn(), markFailed: vi.fn(), expireAccount: vi.fn(),
  });

  expect(result).toEqual({ claimed: 1, published: 1, retried: 0, failed: 0 });
  expect(errorSpy).toHaveBeenCalled();
  errorSpy.mockRestore();
});
