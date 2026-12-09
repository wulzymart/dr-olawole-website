import { afterEach, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { socialInboxItems, socialPostTargets } from "@/lib/db/schema";
import { querySql, stubRows } from "@/lib/db/test-query";
import type { PublishInput } from "../types";
import { xAdapter, xEngagement, xPostPayload, xThreadPayload } from "./x";

vi.mock("server-only", () => ({}));

const { ensureFreshToken } = vi.hoisted(() => ({ ensureFreshToken: vi.fn(async () => "access-token") }));
// Keep the real account/target resolution so its SQL predicates are pinned below.
vi.mock("./base", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./base")>()),
  ensureFreshToken,
}));

vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(getDb).mockReset();
  ensureFreshToken.mockClear();
});

const input: PublishInput = {
  targetId: "t1",
  platform: "x",
  kind: "post",
  text: "Hello",
  options: {},
  media: [],
  account: { provider: "direct", connectedAccountId: "acct-1", externalId: "acct-1" },
};

const image = { id: "m1", url: "https://media.example/pic.png", type: "image/png", alt: "" };

it("builds a single post payload from the target", () => {
  expect(xPostPayload(input)).toEqual({ text: "Hello" });
});

it("splits a long thread into parts under the X text limit", () => {
  const text = `${"a".repeat(200)}\n\n${"b".repeat(200)}`;

  const parts = xThreadPayload({ ...input, kind: "thread", text });

  expect(parts).toEqual([{ text: "a".repeat(200) }, { text: "b".repeat(200) }]);
  for (const part of parts) expect(part.text.length).toBeLessThanOrEqual(280);
});

const accountRow = {
  id: "a1",
  platform: "x",
  provider: "direct",
  connected_account_id: "acct-1",
  external_id: "acct-1",
  display_name: "My account",
  username: "me",
  avatar_url: null,
  status: "connected",
  access_token_ciphertext: "v1.token",
  refresh_token_ciphertext: null,
  token_expires_at: null,
  metadata: {},
};

/**
 * Fakes the drizzle chain the adapter uses and keeps each query object so a
 * test can read back the predicate it was given.
 */
function mockDb(rows: { accounts?: unknown[]; targets?: unknown[]; inbox?: unknown[] }) {
  const accountQuery = stubRows(() => rows.accounts ?? []);
  const targetQuery = stubRows(() => rows.targets ?? []);
  const inboxQuery = stubRows(() => rows.inbox ?? []);
  vi.mocked(getDb).mockReturnValue({
    select: () => ({
      from: (table: unknown) => (
        table === socialPostTargets ? targetQuery : table === socialInboxItems ? inboxQuery : accountQuery
      ),
    }),
  } as never);
  return { accountQuery, targetQuery, inboxQuery };
}

interface FakeResponse {
  body?: unknown;
  bytes?: string;
  status?: number;
  headers?: Record<string, string>;
}

/** Stubs fetch with a queue of responses and records every call. */
function stubFetch(responses: FakeResponse[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const queue = [...responses];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = queue.shift();
    if (!next) throw new Error(`Unexpected fetch call: ${url}`);
    const status = next.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(next.headers),
      json: async () => next.body,
      arrayBuffer: async () => new TextEncoder().encode(next.bytes ?? "").buffer,
    };
  }));
  return calls;
}

it("publishes a post and returns the X id", async () => {
  const { accountQuery } = mockDb({ accounts: [accountRow] });
  const calls = stubFetch([{ body: { data: { id: "111", text: "Hello" } } }]);

  const result = await xAdapter.publish(input);

  expect(result).toEqual({
    providerPostId: "111",
    url: "https://x.com/i/status/111",
    publishedAt: expect.any(String),
  });
  expect(ensureFreshToken).toHaveBeenCalledWith(expect.objectContaining({
    id: "a1", platform: "x", externalId: "acct-1", accessTokenCiphertext: "v1.token",
  }));
  expect(calls[0].url).toBe("https://api.x.com/2/tweets");
  expect(calls[0].init?.method).toBe("POST");
  const headers = new Headers(calls[0].init?.headers);
  expect(headers.get("authorization")).toBe("Bearer access-token");
  expect(headers.get("content-type")).toBe("application/json");
  expect(JSON.parse(String(calls[0].init?.body))).toEqual({ text: "Hello" });

  // The account lookup is pinned: provider, platform and connected account id.
  const where = querySql(accountQuery.where.mock.calls[0][0]);
  expect(where.params).toEqual(["direct", "x", "acct-1"]);
  expect(where.sql).toContain('"social_accounts"."provider"');
  expect(where.sql).toContain('"social_accounts"."platform"');
  expect(where.sql).toContain('"social_accounts"."connected_account_id"');
  expect(accountQuery.limit).toHaveBeenCalledWith(1);
});

it("chains a thread by replying to the previous tweet", async () => {
  mockDb({ accounts: [accountRow] });
  const text = `${"a".repeat(200)}\n\n${"b".repeat(200)}`;
  const calls = stubFetch([
    { body: { data: { id: "111" } } },
    { body: { data: { id: "222" } } },
  ]);

  const result = await xAdapter.publish({ ...input, kind: "thread", text });

  expect(result.providerPostId).toBe("111");
  expect(calls.map((call) => call.url)).toEqual([
    "https://api.x.com/2/tweets",
    "https://api.x.com/2/tweets",
  ]);
  expect(JSON.parse(String(calls[0].init?.body))).toEqual({ text: "a".repeat(200) });
  expect(JSON.parse(String(calls[1].init?.body))).toEqual({
    text: "b".repeat(200),
    reply: { in_reply_to_tweet_id: "111" },
  });
});

it("rejects a thread with no text", async () => {
  mockDb({ accounts: [accountRow] });

  await expect(xAdapter.publish({ ...input, kind: "thread", text: "  " }))
    .rejects.toMatchObject({ name: "StudioError", status: 400 });
});

it("uploads media before posting and references the media id", async () => {
  mockDb({ accounts: [accountRow] });
  const calls = stubFetch([
    { bytes: "image-bytes" },
    { body: { media_id_string: "m1" } },
    {},
    {},
    { body: { data: { id: "111" } } },
  ]);

  await xAdapter.publish({ ...input, media: [image] });

  expect(calls[0].url).toBe("https://media.example/pic.png");
  expect(calls[1].url).toBe("https://upload.twitter.com/1.1/media/upload.json");
  expect(calls[1].init?.method).toBe("POST");
  const initHeaders = new Headers(calls[1].init?.headers);
  expect(initHeaders.get("authorization")).toBe("Bearer access-token");
  expect(initHeaders.get("content-type")).toBe("application/x-www-form-urlencoded");
  const initBody = new URLSearchParams(String(calls[1].init?.body));
  expect(initBody.get("command")).toBe("INIT");
  expect(initBody.get("media_type")).toBe("image/png");
  expect(initBody.get("total_bytes")).toBe("11");
  expect(initBody.get("media_category")).toBeNull();

  expect(calls[2].url).toBe("https://upload.twitter.com/1.1/media/upload.json?command=APPEND&media_id=m1&segment_index=0");
  expect(new Headers(calls[2].init?.headers).get("content-type")).toBe("image/png");
  expect(new TextDecoder().decode(calls[2].init?.body as ArrayBuffer)).toBe("image-bytes");

  expect(calls[3].url).toBe("https://upload.twitter.com/1.1/media/upload.json");
  const finalizeBody = new URLSearchParams(String(calls[3].init?.body));
  expect(finalizeBody.get("command")).toBe("FINALIZE");
  expect(finalizeBody.get("media_id")).toBe("m1");

  expect(JSON.parse(String(calls[4].init?.body))).toEqual({ text: "Hello", media: { media_ids: ["m1"] } });
});

it("maps a rejected token to a reconnect error without leaking it", async () => {
  mockDb({ accounts: [accountRow] });
  stubFetch([{ status: 401, body: { title: "Unauthorized", detail: "Unauthorized", type: "about:blank" } }]);

  const error = await xAdapter.publish(input).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ name: "StudioError", status: 401 });
  expect((error as Error).message).toContain("Reconnect this account");
  expect((error as Error).message).not.toContain("access-token");
});

it("maps a rate limit to a retryable error", async () => {
  mockDb({ accounts: [accountRow] });
  stubFetch([{ status: 429, body: { title: "Too Many Requests", detail: "Too many requests" } }]);

  await expect(xAdapter.publish(input)).rejects.toMatchObject({ name: "StudioError", status: 429 });
});

it("reads post analytics through the account that published it", async () => {
  const { accountQuery, targetQuery } = mockDb({
    targets: [{
      id: "t1", platform: "x", providerPostId: "111",
      publishedAt: "2026-12-09T10:00:00.000Z", connectedAccountId: "acct-1", externalId: "acct-1",
    }],
    accounts: [accountRow],
  });
  const calls = stubFetch([{
    body: {
      data: [{
        id: "111",
        public_metrics: {
          retweet_count: 3, reply_count: 1, like_count: 2, quote_count: 5, bookmark_count: 4, impression_count: 10,
        },
      }],
    },
  }]);

  await expect(xEngagement.analytics(
    { providerPostId: "111", publishedAt: "2026-12-09T10:00:00.000Z" },
    "post",
  )).resolves.toEqual({ impressions: 10, likes: 2, comments: 1, shares: 3, saves: 4 });
  expect(calls[0].url).toBe("https://api.x.com/2/tweets?ids=111&tweet.fields=public_metrics");
  expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer access-token");

  // The target lookup is pinned: provider post id, platform and direct provider, newest first.
  const targetWhere = querySql(targetQuery.where.mock.calls[0][0]);
  expect(targetWhere.params).toEqual(["111", "x", "direct"]);
  expect(targetWhere.sql).toContain('"social_post_targets"."provider_post_id"');
  expect(targetWhere.sql).toContain('"social_post_targets"."platform"');
  expect(targetWhere.sql).toContain('"social_accounts"."provider"');
  expect(targetQuery.limit).toHaveBeenCalledWith(1);

  // The account lookup is pinned too.
  const accountWhere = querySql(accountQuery.where.mock.calls[0][0]);
  expect(accountWhere.params).toEqual(["direct", "x", "acct-1"]);
});

it("throws when X returns no usable post metrics", async () => {
  mockDb({
    targets: [{
      id: "t1", platform: "x", providerPostId: "111",
      publishedAt: "2026-12-09T10:00:00.000Z", connectedAccountId: "acct-1", externalId: "acct-1",
    }],
    accounts: [accountRow],
  });
  stubFetch([{ body: { data: [{ id: "111", public_metrics: { impression_count: null, like_count: null } }] } }]);

  const error = await xEngagement.analytics(
    { providerPostId: "111", publishedAt: "2026-12-09T10:00:00.000Z" },
    "post",
  ).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ name: "StudioError", status: 502 });
  expect((error as Error).message).toContain("metrics");
});

it("reads mentions into the inbox and replies to them", async () => {
  const { accountQuery, inboxQuery } = mockDb({
    accounts: [accountRow],
    inbox: [{ connectedAccountId: "acct-1", externalId: "acct-1" }],
  });
  const created = "2026-12-09T10:00:00.000Z";
  const calls = stubFetch([
    {
      body: {
        data: [{ id: "m1", text: "@me hello", author_id: "u1", created_at: created }],
        includes: {
          users: [{ id: "u1", name: "Ada", username: "ada", profile_image_url: "https://img.example/ada.png" }],
        },
      },
    },
    { body: { data: { id: "r1" } } },
  ]);

  const records = await xEngagement.listInbox({
    since: "2026-12-01T00:00:00.000Z",
    account: { externalId: "acct-1" },
    posts: [],
  });

  expect(records).toEqual([{
    externalId: "m1",
    kind: "mention",
    authorName: "Ada",
    authorAvatar: "https://img.example/ada.png",
    body: "@me hello",
    permalink: "https://x.com/ada/status/m1",
    parentExternalId: null,
    receivedAt: created,
  }]);
  expect(calls[0].url).toBe(
    "https://api.x.com/2/users/acct-1/mentions?max_results=100&tweet.fields=created_at,author_id,referenced_tweets&expansions=author_id&user.fields=name,username,profile_image_url",
  );
  expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer access-token");

  await xEngagement.reply!(records[0], "Thanks!");
  expect(calls[1].url).toBe("https://api.x.com/2/tweets");
  expect(calls[1].init?.method).toBe("POST");
  expect(JSON.parse(String(calls[1].init?.body))).toEqual({
    text: "Thanks!",
    reply: { in_reply_to_tweet_id: "m1" },
  });

  // The mention's owning account is looked up by platform and tweet id, then pinned.
  const inboxWhere = querySql(inboxQuery.where.mock.calls[0][0]);
  expect(inboxWhere.params).toEqual(["x", "m1"]);
  expect(inboxWhere.sql).toContain('"social_inbox_items"."platform"');
  expect(inboxWhere.sql).toContain('"social_inbox_items"."external_id"');
  const accountWhere = querySql(accountQuery.where.mock.calls[0][0]);
  expect(accountWhere.params).toEqual(["direct", "x", "acct-1"]);
});

it("registers the X adapters under direct:x", async () => {
  const { getAdapter, getEngagementAdapter, resetAdapters, resetEngagementAdapters } = await import("../registry");
  const { registerDirectAdapters } = await import("./registry");
  resetAdapters();
  resetEngagementAdapters();

  registerDirectAdapters();

  expect(getAdapter("direct", "x")).toBe(xAdapter);
  expect(getEngagementAdapter("direct", "x")).toBe(xEngagement);
  expect(xAdapter.supports("x", "post")).toBe(true);
  expect(xAdapter.supports("x", "thread")).toBe(true);
  expect(xAdapter.supports("x", "video")).toBe(false);
  expect(xAdapter.supports("linkedin", "post")).toBe(false);
});
