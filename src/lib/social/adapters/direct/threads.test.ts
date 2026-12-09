import { afterEach, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { socialPostTargets } from "@/lib/db/schema";
import { querySql, stubRows } from "@/lib/db/test-query";
import type { InboxRecord, PublishInput } from "../types";
import { threadsAdapter, threadsContainerParams, threadsEngagement } from "./threads";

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
  platform: "threads",
  kind: "post",
  text: "Hello",
  options: {},
  media: [],
  account: { provider: "direct", connectedAccountId: "acct-1", externalId: "acct-1" },
};

const image = { id: "m1", url: "https://media.example/pic.png", type: "image/png", alt: "" };
const secondImage = { id: "m2", url: "https://media.example/two.png", type: "image/png", alt: "Second" };
const video = { id: "m3", url: "https://media.example/clip.mp4", type: "video/mp4", alt: "" };

it("builds the text-only container params", () => {
  expect(threadsContainerParams(input)).toEqual({ media_type: "TEXT", text: "Hello" });
});

it("builds single image and video container params", () => {
  expect(threadsContainerParams({ ...input, media: [image] })).toEqual({
    media_type: "IMAGE",
    text: "Hello",
    image_url: "https://media.example/pic.png",
  });
  expect(threadsContainerParams({ ...input, media: [{ ...image, alt: "A cat" }] })).toEqual({
    media_type: "IMAGE",
    text: "Hello",
    image_url: "https://media.example/pic.png",
    alt_text: "A cat",
  });
  expect(threadsContainerParams({ ...input, media: [video] })).toEqual({
    media_type: "VIDEO",
    text: "Hello",
    video_url: "https://media.example/clip.mp4",
  });
});

const accountRow = {
  id: "a1",
  platform: "threads",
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
function mockDb(rows: { accounts?: unknown[]; targets?: unknown[] }) {
  const accountQuery = stubRows(() => rows.accounts ?? []);
  const targetQuery = stubRows(() => rows.targets ?? []);
  vi.mocked(getDb).mockReturnValue({
    select: () => ({
      from: (table: unknown) => (table === socialPostTargets ? targetQuery : accountQuery),
    }),
  } as never);
  return { accountQuery, targetQuery };
}

interface FakeResponse {
  body?: unknown;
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
    };
  }));
  return calls;
}

/** The form body of a POST as a plain object, for exact comparison. */
function formBody(init?: RequestInit): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(String(init?.body)));
}

it("publishes text by creating a container and then publishing it", async () => {
  mockDb({ accounts: [accountRow] });
  const calls = stubFetch([
    { body: { id: "container-1" } },
    { body: { id: "post-1" } },
  ]);

  const result = await threadsAdapter.publish(input);

  expect(result).toEqual({ providerPostId: "post-1", publishedAt: expect.any(String) });
  expect(calls.map((call) => call.url)).toEqual([
    "https://graph.threads.net/v1.0/acct-1/threads",
    "https://graph.threads.net/v1.0/acct-1/threads_publish",
  ]);
  expect(calls[0].init?.method).toBe("POST");
  const headers = new Headers(calls[0].init?.headers);
  expect(headers.get("authorization")).toBe("Bearer access-token");
  expect(headers.get("content-type")).toBe("application/x-www-form-urlencoded");
  expect(formBody(calls[0].init)).toEqual({ media_type: "TEXT", text: "Hello" });
  expect(formBody(calls[1].init)).toEqual({ creation_id: "container-1" });
  expect(ensureFreshToken).toHaveBeenCalledWith(expect.objectContaining({
    id: "a1", platform: "threads", externalId: "acct-1", accessTokenCiphertext: "v1.token",
  }));
});

it("creates every carousel child container before the carousel parent", async () => {
  mockDb({ accounts: [accountRow] });
  const calls = stubFetch([
    { body: { id: "child-1" } },
    { body: { id: "child-2" } },
    { body: { id: "parent-1" } },
    { body: { id: "post-1" } },
  ]);

  const result = await threadsAdapter.publish({ ...input, kind: "carousel", media: [image, secondImage] });

  expect(result.providerPostId).toBe("post-1");
  expect(threadsContainerParams({ ...input, kind: "carousel", media: [image, secondImage] })).toEqual({
    media_type: "CAROUSEL",
    text: "Hello",
    children: [image, secondImage],
  });

  expect(calls.map((call) => call.url)).toEqual([
    "https://graph.threads.net/v1.0/acct-1/threads",
    "https://graph.threads.net/v1.0/acct-1/threads",
    "https://graph.threads.net/v1.0/acct-1/threads",
    "https://graph.threads.net/v1.0/acct-1/threads_publish",
  ]);
  expect(formBody(calls[0].init)).toEqual({
    media_type: "IMAGE",
    is_carousel_item: "true",
    image_url: "https://media.example/pic.png",
  });
  expect(formBody(calls[1].init)).toEqual({
    media_type: "IMAGE",
    is_carousel_item: "true",
    image_url: "https://media.example/two.png",
    alt_text: "Second",
  });
  expect(formBody(calls[2].init)).toEqual({
    media_type: "CAROUSEL",
    text: "Hello",
    children: "child-1,child-2",
  });
  expect(formBody(calls[3].init)).toEqual({ creation_id: "parent-1" });
});

it("rejects a carousel with fewer than two items", async () => {
  mockDb({ accounts: [accountRow] });

  await expect(threadsAdapter.publish({ ...input, kind: "carousel", media: [image] }))
    .rejects.toMatchObject({ name: "StudioError", status: 400 });
});

it("maps a rejected token to a reconnect error without leaking it", async () => {
  mockDb({ accounts: [accountRow] });
  stubFetch([{
    status: 401,
    body: { error: { message: "Invalid OAuth access token", type: "OAuthException", code: 190 } },
  }]);

  const error = await threadsAdapter.publish(input).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ name: "StudioError", status: 401 });
  expect((error as Error).message).toContain("Reconnect this account");
  expect((error as Error).message).not.toContain("access-token");
});

it("maps a rate limit to a retryable error", async () => {
  mockDb({ accounts: [accountRow] });
  stubFetch([{ status: 429, body: { error: { message: "Too many requests", code: 32 } } }]);

  await expect(threadsAdapter.publish(input)).rejects.toMatchObject({ name: "StudioError", status: 429 });
});

it("reads post analytics through the account that published it", async () => {
  const { accountQuery, targetQuery } = mockDb({
    targets: [{
      id: "t1", platform: "threads", providerPostId: "post-1",
      publishedAt: "2026-12-09T10:00:00.000Z", connectedAccountId: "acct-1", externalId: "acct-1",
    }],
    accounts: [accountRow],
  });
  const calls = stubFetch([{
    body: {
      data: [
        { name: "views", period: "lifetime", values: [{ value: 10 }] },
        { name: "likes", period: "lifetime", values: [{ value: 2 }] },
        { name: "replies", period: "lifetime", values: [{ value: 1 }] },
        { name: "reposts", period: "lifetime", values: [{ value: 3 }] },
      ],
    },
  }]);

  await expect(threadsEngagement.analytics(
    { providerPostId: "post-1", publishedAt: "2026-12-09T10:00:00.000Z" },
    "post",
  )).resolves.toEqual({ impressions: 10, likes: 2, comments: 1, shares: 3 });
  expect(calls[0].url).toBe("https://graph.threads.net/v1.0/post-1/insights?metric=views,likes,replies,reposts");
  expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer access-token");

  // The target lookup is pinned: provider post id, platform and direct provider, newest first.
  const targetWhere = querySql(targetQuery.where.mock.calls[0][0]);
  expect(targetWhere.params).toEqual(["post-1", "threads", "direct"]);
  expect(targetQuery.limit).toHaveBeenCalledWith(1);

  // The account lookup is pinned too.
  const accountWhere = querySql(accountQuery.where.mock.calls[0][0]);
  expect(accountWhere.params).toEqual(["direct", "threads", "acct-1"]);
});

it("throws when Threads returns no usable post metrics", async () => {
  mockDb({
    targets: [{
      id: "t1", platform: "threads", providerPostId: "post-1",
      publishedAt: "2026-12-09T10:00:00.000Z", connectedAccountId: "acct-1", externalId: "acct-1",
    }],
    accounts: [accountRow],
  });
  stubFetch([{ body: { data: [{ name: "views", values: [{ value: null }] }] } }]);

  const error = await threadsEngagement.analytics(
    { providerPostId: "post-1", publishedAt: "2026-12-09T10:00:00.000Z" },
    "post",
  ).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ name: "StudioError", status: 502 });
  expect((error as Error).message).toContain("metrics");
});

it("reads replies on published posts into the inbox", async () => {
  mockDb({ accounts: [accountRow] });
  const created = "2026-12-09T10:00:00.000Z";
  const calls = stubFetch([{
    body: {
      data: [{
        id: "comment-1",
        text: "Nice post",
        timestamp: created,
        username: "ada",
        permalink: "https://www.threads.net/@ada/post/comment-1",
        replied_to: { id: "post-1" },
        owner: { username: "ada", profile_pic: "https://img.example/ada.png" },
      }],
    },
  }]);

  const records = await threadsEngagement.listInbox({
    since: "2026-12-01T00:00:00.000Z",
    account: { externalId: "acct-1" },
    posts: [{ providerPostId: "post-1", kind: "post" }],
  });

  expect(records).toEqual([{
    externalId: "comment-1",
    kind: "comment",
    authorName: "ada",
    authorAvatar: "https://img.example/ada.png",
    body: "Nice post",
    permalink: "https://www.threads.net/@ada/post/comment-1",
    parentExternalId: "post-1",
    receivedAt: created,
  }]);
  expect(calls[0].url).toBe(
    "https://graph.threads.net/v1.0/post-1/replies?fields=id,text,timestamp,username,permalink,replied_to,owner",
  );
  expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer access-token");
});

it("replies to an item through its parent post", async () => {
  mockDb({
    targets: [{
      id: "t1", platform: "threads", providerPostId: "post-1",
      publishedAt: "2026-12-09T10:00:00.000Z", connectedAccountId: "acct-1", externalId: "acct-1",
    }],
    accounts: [accountRow],
  });
  const calls = stubFetch([{ body: { id: "reply-1" } }]);
  const item: InboxRecord = {
    externalId: "comment-1",
    kind: "comment",
    authorName: "Ada",
    body: "@me hello",
    permalink: null,
    parentExternalId: "post-1",
    receivedAt: "2026-12-09T10:00:00.000Z",
  };

  await threadsEngagement.reply!(item, "Thanks!");

  expect(calls[0].url).toBe("https://graph.threads.net/v1.0/post-1/replies");
  expect(calls[0].init?.method).toBe("POST");
  expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer access-token");
  // reply_to_id comes from the item's parent, not the item itself.
  expect(formBody(calls[0].init)).toEqual({ media_type: "TEXT", text: "Thanks!", reply_to_id: "post-1" });
});

it("registers the Threads adapters under direct:threads", async () => {
  const { getAdapter, getEngagementAdapter, resetAdapters, resetEngagementAdapters } = await import("../registry");
  const { registerDirectAdapters } = await import("./registry");
  resetAdapters();
  resetEngagementAdapters();

  registerDirectAdapters();

  expect(getAdapter("direct", "threads")).toBe(threadsAdapter);
  expect(getEngagementAdapter("direct", "threads")).toBe(threadsEngagement);
  expect(threadsAdapter.supports("threads", "post")).toBe(true);
  expect(threadsAdapter.supports("threads", "carousel")).toBe(true);
  expect(threadsAdapter.supports("threads", "story")).toBe(false);
  expect(threadsAdapter.supports("x", "post")).toBe(false);
});
