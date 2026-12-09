import { beforeEach, expect, it, vi } from "vitest";
import type { EngagementAdapter, InboxKind, InboxRecord } from "../adapters/types";
import { registerEngagementAdapter, resetEngagementAdapters } from "../adapters/registry";
import {
  capPosts,
  mergeInboxItem,
  syncInbox,
  upsertInboxItem,
  type InboxAccount,
} from "./inbox";

vi.mock("server-only", () => ({}));

const { enqueueEvent } = vi.hoisted(() => ({ enqueueEvent: vi.fn(async () => 0) }));
vi.mock("@/lib/social/webhooks/dispatch", () => ({ enqueueEvent }));

beforeEach(() => vi.clearAllMocks());

const NOW = new Date("2026-12-08T12:00:00.000Z");
const WINDOW_START = "2026-11-24T12:00:00.000Z";

it("keeps local reply state when the platform resends an item", () => {
  const merged = mergeInboxItem(
    { external_id: "c1", read: true, replied_at: "2026-12-02T10:00:00.000Z", reply_body: "Thanks" } as never,
    { externalId: "c1", kind: "comment", authorName: "ada", body: "Great", receivedAt: "2026-12-01T10:00:00.000Z" },
  );
  expect(merged).toMatchObject({ external_id: "c1", body: "Great", read: true, reply_body: "Thanks" });
});

it("defaults a new item to unread", () => {
  expect(mergeInboxItem(null, { externalId: "c2", kind: "mention", authorName: "x", body: "hi", receivedAt: "2026-12-01T10:00:00.000Z" }))
    .toMatchObject({ external_id: "c2", read: false, replied_at: null });
});

it("refreshes platform fields but keeps the local reply timestamp", () => {
  const merged = mergeInboxItem(
    { external_id: "c1", read: true, replied_at: "2026-12-02T10:00:00.000Z", reply_body: "Thanks" },
    {
      externalId: "c1",
      kind: "comment",
      authorName: "ada",
      authorAvatar: "https://img.example/ada.png",
      body: "Edited",
      permalink: "https://instagram.example/c1",
      parentExternalId: "p1",
      receivedAt: "2026-12-03T10:00:00.000Z",
    },
  );
  expect(merged).toMatchObject({
    external_id: "c1",
    author_name: "ada",
    author_avatar: "https://img.example/ada.png",
    body: "Edited",
    permalink: "https://instagram.example/c1",
    parent_external_id: "p1",
    received_at: "2026-12-03T10:00:00.000Z",
    read: true,
    replied_at: "2026-12-02T10:00:00.000Z",
    reply_body: "Thanks",
  });
});

function account(extra: Partial<InboxAccount> = {}): InboxAccount {
  return {
    id: "a1",
    platform: "instagram",
    provider: "composio",
    externalId: "ig-1",
    posts: [{ providerPostId: "p1", kind: "post" }],
    lastReceivedAt: null,
    ...extra,
  };
}

function record(externalId: string): InboxRecord {
  return {
    externalId,
    kind: "comment",
    authorName: "ada",
    body: "hi",
    receivedAt: "2026-12-01T10:00:00.000Z",
  };
}

function engagement(
  listInbox: EngagementAdapter["listInbox"],
  kinds: InboxKind[] = ["comment"],
): EngagementAdapter {
  return { analytics: async () => ({}), inboxKinds: () => kinds, listInbox };
}

it("reads each account from a day before its newest stored item and counts the upserts", async () => {
  const reads: { account: InboxAccount; since: string; posts: InboxAccount["posts"] }[] = [];
  const upserted: string[] = [];

  const outcome = await syncInbox({
    now: () => NOW,
    loadAccounts: async (windowStart) => {
      expect(windowStart).toBe(WINDOW_START);
      return [account({ lastReceivedAt: "2026-12-05T10:00:00.000Z" })];
    },
    listInbox: async (from, input) => {
      reads.push({ account: from, since: input.since, posts: input.posts });
      return [record("c1"), record("c2")];
    },
    upsert: async (_from, incoming) => {
      upserted.push(incoming.externalId);
      return incoming.externalId === "c1" ? "inserted" : "updated";
    },
    recordFailure: () => {},
  });

  expect(outcome).toEqual({ fetched: 2, inserted: 1, updated: 1 });
  expect(reads).toHaveLength(1);
  expect(reads[0].since).toBe("2026-12-04T10:00:00.000Z");
  expect(reads[0].posts).toEqual([{ providerPostId: "p1", kind: "post" }]);
  expect(upserted).toEqual(["c1", "c2"]);
  expect(enqueueEvent).toHaveBeenCalledTimes(1);
  expect(enqueueEvent).toHaveBeenCalledWith("inbox.message", { platform: "instagram", externalId: "c1" });
});

it("starts the window at the beginning when nothing is stored", async () => {
  let since = "";

  await syncInbox({
    now: () => NOW,
    loadAccounts: async () => [account()],
    listInbox: async (_from, input) => {
      since = input.since;
      return [];
    },
    upsert: async () => "inserted",
    recordFailure: () => {},
  });

  expect(since).toBe(WINDOW_START);
});

it("records a failing account and keeps syncing the others", async () => {
  const failures: string[] = [];
  const upserted: string[] = [];

  const outcome = await syncInbox({
    now: () => NOW,
    loadAccounts: async () => [account({ id: "bad" }), account({ id: "good" })],
    listInbox: async (from) => {
      if (from.id === "bad") throw new Error("rate limited");
      return [record("c9")];
    },
    upsert: async (_from, incoming) => {
      upserted.push(incoming.externalId);
      return "inserted";
    },
    recordFailure: (id) => {
      failures.push(id);
    },
  });

  expect(outcome).toEqual({ fetched: 1, inserted: 1, updated: 0 });
  expect(failures).toEqual(["bad"]);
  expect(upserted).toEqual(["c9"]);
});

it("passes the account and the window to the adapter", async () => {
  const listInbox = vi.fn(async () => [record("c1")]);
  registerEngagementAdapter("composio:instagram", engagement(listInbox));
  try {
    const outcome = await syncInbox({
      now: () => NOW,
      loadAccounts: async () => [account()],
      upsert: async () => "inserted",
      recordFailure: () => {},
    });

    expect(outcome).toEqual({ fetched: 1, inserted: 1, updated: 0 });
    expect(listInbox).toHaveBeenCalledWith({
      since: WINDOW_START,
      account: { externalId: "ig-1" },
      posts: [{ providerPostId: "p1", kind: "post" }],
    });
  } finally {
    resetEngagementAdapters();
  }
});

it("reads an account even when it has no recent posts", async () => {
  const listInbox = vi.fn(async () => []);

  await syncInbox({
    now: () => NOW,
    loadAccounts: async () => [account({ posts: [] })],
    listInbox,
    upsert: async () => "inserted",
    recordFailure: () => {},
  });

  expect(listInbox).toHaveBeenCalledTimes(1);
  expect(listInbox).toHaveBeenCalledWith(
    expect.objectContaining({ id: "a1", platform: "instagram" }),
    { since: WINDOW_START, posts: [] },
  );
});

it("keeps the newest five posts per account", () => {
  const rows: Parameters<typeof capPosts>[0] = Array.from({ length: 12 }, (_, index) => ({
    accountId: "a1",
    providerPostId: `p${index}`,
    kind: "post" as const,
  }));
  rows.push({ accountId: null, providerPostId: "orphan", kind: "post" });
  rows.push({ accountId: "a2", providerPostId: "other", kind: "reel" });

  const posts = capPosts(rows);

  expect(posts.get("a1")).toHaveLength(5);
  expect(posts.get("a1")?.[0]).toEqual({ providerPostId: "p0", kind: "post" });
  expect(posts.get("a2")).toEqual([{ providerPostId: "other", kind: "reel" }]);
  expect([...posts.values()].flat().some((post) => post.providerPostId === "orphan")).toBe(false);
});

function fakeDb(existing: Record<string, unknown>[]) {
  const rows: Record<string, unknown>[] = [];
  const conflicts: Record<string, unknown>[] = [];
  return {
    rows,
    conflicts,
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => existing,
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
    },
  };
}

it("inserts the merged values but never overwrites local reply state on conflict", async () => {
  const { rows, conflicts, db } = fakeDb([
    { external_id: "c1", read: true, replied_at: "2026-12-02T10:00:00.000Z", reply_body: "Thanks" },
  ]);

  const outcome = await upsertInboxItem(account(), record("c1"), db as never);

  expect(outcome).toBe("updated");
  expect(rows[0]).toMatchObject({
    account_id: "a1",
    platform: "instagram",
    external_id: "c1",
    body: "hi",
    read: true,
    replied_at: "2026-12-02T10:00:00.000Z",
    reply_body: "Thanks",
  });

  const set = (conflicts[0] as { set: Record<string, unknown> }).set;
  expect(set).toMatchObject({
    account_id: "a1",
    external_id: "c1",
    kind: "comment",
    author_name: "ada",
    body: "hi",
    received_at: "2026-12-01T10:00:00.000Z",
  });
  for (const local of ["read", "replied_at", "reply_body"]) expect(set).not.toHaveProperty(local);
});

it("inserts a never seen item unread", async () => {
  const { rows, db } = fakeDb([]);

  const outcome = await upsertInboxItem(account(), record("c2"), db as never);

  expect(outcome).toBe("inserted");
  expect(rows[0]).toMatchObject({ external_id: "c2", read: false, replied_at: null, reply_body: null });
});
