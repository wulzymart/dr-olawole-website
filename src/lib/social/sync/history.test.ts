import { expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { socialExternalPosts } from "@/lib/db/schema";
import type { HistoryRecord } from "../adapters/types";
import {
  mergeExternalPost,
  syncExternalPosts,
  upsertExternalPost,
  type ExternalRecord,
  type HistoryAccount,
} from "./history";

vi.mock("server-only", () => ({}));

const NOW = "2026-12-08T12:00:00.000Z";

it("updates metrics but keeps the first published_at", () => {
  expect(mergeExternalPost(
    { external_id: "1", published_at: "2026-12-01T10:00:00.000Z", metrics: { likes: 2 } } as never,
    { externalId: "1", platform: "x", body: "Hi", permalink: "https://x/1", publishedAt: "2026-12-01T10:00:00.000Z", metrics: { likes: 5 } },
  )).toMatchObject({ external_id: "1", published_at: "2026-12-01T10:00:00.000Z", metrics: { likes: 5 } });
});

it("keeps the stored fields a later read does not return", () => {
  expect(mergeExternalPost(
    {
      external_id: "1",
      published_at: "2026-12-01T10:00:00.000Z",
      body: "old body",
      permalink: "https://x/1",
      metrics: { likes: 2, comments: 1 },
    },
    {
      externalId: "1",
      platform: "x",
      body: "",
      permalink: null,
      publishedAt: "2026-12-02T10:00:00.000Z",
      metrics: { likes: 5 },
    },
  )).toMatchObject({
    body: "old body",
    permalink: "https://x/1",
    published_at: "2026-12-01T10:00:00.000Z",
    metrics: { likes: 5, comments: 1 },
  });
});

it("takes every field from the incoming record when nothing is stored", () => {
  expect(mergeExternalPost(null, {
    externalId: "9",
    platform: "instagram",
    body: "New",
    permalink: "https://ig/9",
    publishedAt: NOW,
    metrics: { likes: 1, reach: undefined, comments: Number.NaN },
  })).toEqual({
    external_id: "9",
    platform: "instagram",
    body: "New",
    permalink: "https://ig/9",
    published_at: NOW,
    metrics: { likes: 1 },
  });
});

function account(id: string, extra: Partial<HistoryAccount> = {}): HistoryAccount {
  return { id, platform: "x", provider: "composio", externalId: `u-${id}`, lastFetchedAt: null, ...extra };
}

function record(externalId: string, extra: Partial<HistoryRecord> = {}): HistoryRecord {
  return { externalId, body: `body ${externalId}`, permalink: null, publishedAt: NOW, metrics: { likes: 1 }, ...extra };
}

it("stores every history record under its account's platform", async () => {
  const upserts: { account: string; record: ExternalRecord }[] = [];

  const outcome = await syncExternalPosts({
    loadAccounts: async () => [account("a1"), account("a2", { platform: "instagram" })],
    listHistory: async (a) =>
      a.id === "a1"
        ? [record("1"), record("2")]
        : [record("3", { permalink: "https://ig/3" })],
    upsert: async (a, incoming) => {
      upserts.push({ account: a.id, record: incoming });
    },
    recordFailure: () => {},
  });

  expect(outcome).toEqual({ fetched: 3, stored: 3 });
  expect(upserts.map((u) => [u.account, u.record.platform, u.record.externalId])).toEqual([
    ["a1", "x", "1"],
    ["a1", "x", "2"],
    ["a2", "instagram", "3"],
  ]);
  expect(upserts[2].record.permalink).toBe("https://ig/3");
});

it("records one account's failure and keeps syncing the rest", async () => {
  const failures: string[] = [];
  const stored: string[] = [];

  const outcome = await syncExternalPosts({
    loadAccounts: async () => [account("bad"), account("good")],
    listHistory: async (a) => {
      if (a.id === "bad") throw new Error("rate limited");
      return [record("2")];
    },
    upsert: async (a) => {
      stored.push(a.id);
    },
    recordFailure: (id) => {
      failures.push(id);
    },
  });

  expect(outcome).toEqual({ fetched: 1, stored: 1 });
  expect(failures).toEqual(["bad"]);
  expect(stored).toEqual(["good"]);
});

it("skips an account whose history was fetched less than six hours ago", async () => {
  const read: string[] = [];

  const outcome = await syncExternalPosts({
    now: () => new Date("2026-12-08T12:00:00.000Z"),
    loadAccounts: async () => [
      account("fresh", { lastFetchedAt: "2026-12-08T08:00:00.000Z" }),
      account("stale", { lastFetchedAt: "2026-12-08T05:59:00.000Z" }),
      account("never"),
    ],
    listHistory: async (a) => {
      read.push(a.id);
      return [record(a.id)];
    },
    upsert: async () => {},
    recordFailure: () => {},
  });

  expect(read).toEqual(["stale", "never"]);
  expect(outcome).toEqual({ fetched: 2, stored: 2 });
});

it("upserts by platform and external id and refreshes the fetch time", async () => {
  const rows: Record<string, unknown>[] = [];
  const conflicts: Record<string, unknown>[] = [];
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{
            external_id: "1",
            published_at: "2026-12-01T10:00:00.000Z",
            body: "old body",
            permalink: null,
            metrics: { likes: 2 },
          }],
        }),
      }),
    }),
    insert: () => ({
      values: (row: Record<string, unknown>) => ({
        onConflictDoUpdate: async (options: Record<string, unknown>) => {
          rows.push(row);
          conflicts.push(options);
        },
      }),
    }),
  };

  await upsertExternalPost(
    account("a1"),
    {
      externalId: "1",
      platform: "x",
      body: "new body",
      permalink: "https://x/1",
      publishedAt: "2026-12-02T10:00:00.000Z",
      metrics: { likes: 5 },
    },
    db as never,
  );

  expect(rows[0]).toMatchObject({
    account_id: "a1",
    external_id: "1",
    platform: "x",
    body: "new body",
    permalink: "https://x/1",
    published_at: "2026-12-01T10:00:00.000Z",
    metrics: { likes: 5 },
    fetched_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
  });

  const conflict = conflicts[0] as { target: unknown; set: Record<string, unknown> };
  expect(conflict.target).toEqual([socialExternalPosts.platform, socialExternalPosts.external_id]);
  expect(Object.keys(conflict.set).sort()).toEqual([
    "account_id", "body", "fetched_at", "metrics", "permalink", "published_at",
  ]);
  expect(conflict.set).toMatchObject({
    account_id: "a1",
    body: "new body",
    permalink: "https://x/1",
    metrics: { likes: 5 },
    fetched_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
  });
  // The first stored date survives through coalesce, even under a concurrent insert.
  const rendered = new PgDialect().sqlToQuery(conflict.set.published_at as SQL);
  expect(rendered.sql).toBe('coalesce("social_external_posts"."published_at", excluded.published_at)');
});
