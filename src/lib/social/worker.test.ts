import { expect, it, vi } from "vitest";
import { querySql } from "@/lib/db/test-query";
import type { PublishInput } from "./adapters/types";
import { claimDueTargetsSql, runWorker } from "./worker";

vi.mock("server-only", () => ({}));
vi.mock("./posts", () => ({ recomputePostStatus: vi.fn(), recordWorkerRun: vi.fn() }));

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

it("never republishes a target that already has a provider id", async () => {
  const publish = vi.fn();
  await runWorker({
    claim: async () => [row("a", { provider_post_id: "remote-a" })],
    adapterFor: () => ({ provider: "composio", supports: () => true, publish }),
    markPublished: vi.fn(), markRetry: vi.fn(), markFailed: vi.fn(), expireAccount: vi.fn(),
  });
  expect(publish).not.toHaveBeenCalled();
});
