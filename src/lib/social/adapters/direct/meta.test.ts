import { afterEach, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { socialPostTargets } from "@/lib/db/schema";
import { querySql, stubRows } from "@/lib/db/test-query";
import type { InboxRecord, PublishInput } from "../types";
import {
  facebookAdapter,
  facebookEngagement,
  facebookPostParams,
  instagramAdapter,
  instagramContainerParams,
  instagramEngagement,
  metaAdapters,
} from "./meta";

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

const GRAPH = "https://graph.facebook.com/v21.0";

const base: PublishInput = {
  targetId: "t1",
  platform: "facebook",
  kind: "post",
  text: "Hello",
  options: {},
  media: [],
  account: { provider: "direct", connectedAccountId: "page-1", externalId: "page-1" },
};

const igBase: PublishInput = {
  ...base,
  platform: "instagram",
  account: { provider: "direct", connectedAccountId: "ig-1", externalId: "ig-1" },
};

const image = { id: "m1", url: "https://media.example/pic.png", type: "image/png", alt: "" };
const secondImage = { id: "m2", url: "https://media.example/two.png", type: "image/png", alt: "Second" };
const video = { id: "m3", url: "https://media.example/v.mp4", type: "video/mp4", alt: "" };

it("builds a Facebook page post, adding the link only when set", () => {
  expect(facebookPostParams(base)).toEqual({ message: "Hello" });
  expect(facebookPostParams({ ...base, options: { link: "https://example.com" } }))
    .toEqual({ message: "Hello", link: "https://example.com" });
  expect(facebookPostParams({ ...base, options: { link: "  " } })).toEqual({ message: "Hello" });
});

it("builds the Instagram image, reel and story container params", () => {
  expect(instagramContainerParams({ ...igBase, media: [image] })).toEqual({
    media_type: "IMAGE",
    image_url: "https://media.example/pic.png",
    caption: "Hello",
  });
  expect(instagramContainerParams({ ...igBase, kind: "reel", media: [video] })).toEqual({
    media_type: "REELS",
    video_url: "https://media.example/v.mp4",
    caption: "Hello",
  });
  expect(instagramContainerParams({ ...igBase, kind: "story", media: [image] })).toEqual({
    media_type: "STORIES",
    image_url: "https://media.example/pic.png",
  });
  expect(instagramContainerParams({ ...igBase, kind: "story", media: [video] })).toEqual({
    media_type: "STORIES",
    video_url: "https://media.example/v.mp4",
  });
});

it("builds a carousel container from its media", () => {
  expect(instagramContainerParams({ ...igBase, kind: "carousel", media: [image, secondImage] })).toEqual({
    media_type: "CAROUSEL",
    caption: "Hello",
    children: [image, secondImage],
  });
});

function accountRow(platform: "facebook" | "instagram", externalId: string) {
  return {
    id: "a1",
    platform,
    provider: "direct",
    connected_account_id: externalId,
    external_id: externalId,
    display_name: "My account",
    username: "me",
    avatar_url: null,
    status: "connected",
    access_token_ciphertext: "v1.token",
    refresh_token_ciphertext: null,
    token_expires_at: null,
    metadata: {},
  };
}

function targetRow(platform: "facebook" | "instagram", providerPostId: string, externalId: string) {
  return {
    id: "t1",
    platform,
    providerPostId,
    publishedAt: "2026-12-09T10:00:00.000Z",
    connectedAccountId: externalId,
    externalId,
  };
}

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

it("publishes a Facebook text post to the page feed", async () => {
  mockDb({ accounts: [accountRow("facebook", "page-1")] });
  const calls = stubFetch([{ body: { id: "page-1_123" } }]);

  const result = await facebookAdapter.publish(base);

  expect(result).toEqual({
    providerPostId: "page-1_123",
    url: "https://www.facebook.com/page-1_123",
    publishedAt: expect.any(String),
  });
  expect(calls.map((call) => call.url)).toEqual([`${GRAPH}/page-1/feed`]);
  expect(calls[0].init?.method).toBe("POST");
  const headers = new Headers(calls[0].init?.headers);
  expect(headers.get("authorization")).toBe("Bearer access-token");
  expect(headers.get("content-type")).toBe("application/x-www-form-urlencoded");
  expect(formBody(calls[0].init)).toEqual({ message: "Hello" });
  expect(ensureFreshToken).toHaveBeenCalledWith(expect.objectContaining({
    id: "a1", platform: "facebook", externalId: "page-1", accessTokenCiphertext: "v1.token",
  }));
});

it("publishes a Facebook photo through the photos edge", async () => {
  mockDb({ accounts: [accountRow("facebook", "page-1")] });
  const calls = stubFetch([{ body: { id: "photo-1", post_id: "page-1_123" } }]);

  const result = await facebookAdapter.publish({ ...base, media: [image] });

  expect(result.providerPostId).toBe("page-1_123");
  expect(calls[0].url).toBe(`${GRAPH}/page-1/photos`);
  expect(formBody(calls[0].init)).toEqual({ url: image.url, caption: "Hello" });
});

it("publishes a Facebook video through the videos edge", async () => {
  mockDb({ accounts: [accountRow("facebook", "page-1")] });
  const calls = stubFetch([{ body: { id: "video-1" } }]);

  const result = await facebookAdapter.publish({ ...base, media: [video] });

  expect(result).toEqual({
    providerPostId: "video-1",
    url: "https://www.facebook.com/watch/?v=video-1",
    publishedAt: expect.any(String),
  });
  expect(calls[0].url).toBe(`${GRAPH}/page-1/videos`);
  expect(formBody(calls[0].init)).toEqual({ file_url: video.url, description: "Hello" });
});

it("attaches every Facebook image to one feed post", async () => {
  mockDb({ accounts: [accountRow("facebook", "page-1")] });
  const calls = stubFetch([
    { body: { id: "photo-1" } },
    { body: { id: "photo-2" } },
    { body: { id: "page-1_123" } },
  ]);

  const result = await facebookAdapter.publish({ ...base, media: [image, secondImage] });

  expect(result.providerPostId).toBe("page-1_123");
  expect(calls.map((call) => call.url)).toEqual([
    `${GRAPH}/page-1/photos`,
    `${GRAPH}/page-1/photos`,
    `${GRAPH}/page-1/feed`,
  ]);
  expect(formBody(calls[0].init)).toEqual({ url: image.url, published: "false" });
  expect(formBody(calls[2].init)).toEqual({
    message: "Hello",
    attached_media: JSON.stringify([{ media_fbid: "photo-1" }, { media_fbid: "photo-2" }]),
  });
});

it("publishes a Facebook reel through start, upload and finish", async () => {
  mockDb({ accounts: [accountRow("facebook", "page-1")] });
  const uploadUrl = "https://rupload.facebook.com/video-upload/v21.0/video-1";
  const calls = stubFetch([
    { body: { video_id: "video-1", upload_url: uploadUrl } },
    { body: { success: true } },
    { body: { success: true } },
  ]);

  const result = await facebookAdapter.publish({ ...base, kind: "reel", media: [video] });

  expect(result).toEqual({
    providerPostId: "video-1",
    url: "https://www.facebook.com/reel/video-1",
    publishedAt: expect.any(String),
  });
  expect(calls.map((call) => call.url)).toEqual([
    `${GRAPH}/page-1/video_reels`,
    uploadUrl,
    `${GRAPH}/page-1/video_reels`,
  ]);
  expect(formBody(calls[0].init)).toEqual({ upload_phase: "start" });
  const uploadHeaders = new Headers(calls[1].init?.headers);
  expect(uploadHeaders.get("authorization")).toBe("OAuth access-token");
  expect(uploadHeaders.get("file_url")).toBe(video.url);
  expect(formBody(calls[2].init)).toEqual({
    upload_phase: "finish",
    video_id: "video-1",
    video_state: "PUBLISHED",
    description: "Hello",
  });
});

it("publishes a Facebook photo story as an unpublished photo then a story", async () => {
  mockDb({ accounts: [accountRow("facebook", "page-1")] });
  const calls = stubFetch([
    { body: { id: "photo-1" } },
    { body: { success: true, post_id: "story-1" } },
  ]);

  const result = await facebookAdapter.publish({ ...base, kind: "story", media: [image] });

  expect(result).toEqual({
    providerPostId: "story-1",
    url: "https://www.facebook.com/story-1",
    publishedAt: expect.any(String),
  });
  expect(calls.map((call) => call.url)).toEqual([
    `${GRAPH}/page-1/photos`,
    `${GRAPH}/page-1/photo_stories`,
  ]);
  expect(formBody(calls[0].init)).toEqual({ url: image.url, published: "false" });
  expect(formBody(calls[1].init)).toEqual({ photo_id: "photo-1" });
});

it("publishes a Facebook video story through the video_stories upload", async () => {
  mockDb({ accounts: [accountRow("facebook", "page-1")] });
  const uploadUrl = "https://rupload.facebook.com/video-upload/v21.0/video-1";
  const calls = stubFetch([
    { body: { video_id: "video-1", upload_url: uploadUrl } },
    { body: { success: true } },
    { body: { success: true, post_id: "story-1" } },
  ]);

  const result = await facebookAdapter.publish({ ...base, kind: "story", media: [video] });

  expect(result.providerPostId).toBe("story-1");
  expect(calls.map((call) => call.url)).toEqual([
    `${GRAPH}/page-1/video_stories`,
    uploadUrl,
    `${GRAPH}/page-1/video_stories`,
  ]);
  expect(formBody(calls[0].init)).toEqual({ upload_phase: "start" });
  expect(formBody(calls[2].init)).toEqual({ upload_phase: "finish", video_id: "video-1" });
});

it("rejects a Facebook story without media", async () => {
  mockDb({ accounts: [accountRow("facebook", "page-1")] });

  await expect(facebookAdapter.publish({ ...base, kind: "story" }))
    .rejects.toMatchObject({ name: "StudioError", status: 400 });
});

it("rejects a Facebook story with more than one media item", async () => {
  mockDb({ accounts: [accountRow("facebook", "page-1")] });
  stubFetch([]);

  await expect(facebookAdapter.publish({ ...base, kind: "story", media: [image, secondImage] }))
    .rejects.toMatchObject({ name: "StudioError", status: 400 });
});

it("rejects a Facebook post with more than one video", async () => {
  mockDb({ accounts: [accountRow("facebook", "page-1")] });
  stubFetch([]);

  await expect(facebookAdapter.publish({
    ...base,
    media: [video, { ...video, id: "m4", url: "https://media.example/w.mp4" }],
  })).rejects.toMatchObject({ name: "StudioError", status: 400 });
});

it("maps a rejected Meta token to a reconnect error without leaking it", async () => {
  mockDb({ accounts: [accountRow("facebook", "page-1")] });
  stubFetch([{
    status: 400,
    body: { error: { message: "Invalid OAuth access token", type: "OAuthException", code: 190 } },
  }]);

  const error = await facebookAdapter.publish(base).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ name: "StudioError", status: 401 });
  expect((error as Error).message).toContain("Reconnect this account");
  expect((error as Error).message).not.toContain("access-token");
});

it("maps a Meta rate limit to a retryable error", async () => {
  mockDb({ accounts: [accountRow("facebook", "page-1")] });
  stubFetch([{ status: 400, body: { error: { message: "Too many calls", code: 32 } } }]);

  await expect(facebookAdapter.publish(base)).rejects.toMatchObject({ name: "StudioError", status: 429 });
});

it("publishes an Instagram image post as a container then a publish", async () => {
  mockDb({ accounts: [accountRow("instagram", "ig-1")] });
  const calls = stubFetch([{ body: { id: "container-1" } }, { body: { id: "media-1" } }]);

  const result = await instagramAdapter.publish({ ...igBase, media: [image] });

  expect(result).toEqual({ providerPostId: "media-1", publishedAt: expect.any(String) });
  expect(calls.map((call) => call.url)).toEqual([
    `${GRAPH}/ig-1/media`,
    `${GRAPH}/ig-1/media_publish`,
  ]);
  // IMAGE is inferred from image_url; the API does not accept it as a media_type.
  expect(formBody(calls[0].init)).toEqual({ image_url: image.url, caption: "Hello" });
  expect(formBody(calls[1].init)).toEqual({ creation_id: "container-1" });
  expect(ensureFreshToken).toHaveBeenCalledWith(expect.objectContaining({
    platform: "instagram", externalId: "ig-1",
  }));
});

it("publishes an Instagram reel after its container finishes processing", async () => {
  mockDb({ accounts: [accountRow("instagram", "ig-1")] });
  const calls = stubFetch([
    { body: { id: "container-1" } },
    { body: { status_code: "FINISHED" } },
    { body: { id: "media-1" } },
  ]);

  const result = await instagramAdapter.publish({ ...igBase, kind: "reel", media: [video] });

  expect(result.providerPostId).toBe("media-1");
  expect(calls.map((call) => call.url)).toEqual([
    `${GRAPH}/ig-1/media`,
    `${GRAPH}/container-1?fields=status_code`,
    `${GRAPH}/ig-1/media_publish`,
  ]);
  expect(formBody(calls[0].init)).toEqual({
    media_type: "REELS",
    video_url: video.url,
    caption: "Hello",
  });
});

it("publishes an Instagram story without a caption", async () => {
  mockDb({ accounts: [accountRow("instagram", "ig-1")] });
  const calls = stubFetch([{ body: { id: "container-1" } }, { body: { id: "media-1" } }]);

  await instagramAdapter.publish({ ...igBase, kind: "story", media: [image] });

  expect(formBody(calls[0].init)).toEqual({ media_type: "STORIES", image_url: image.url });
});

it("creates every Instagram carousel child before the carousel parent", async () => {
  mockDb({ accounts: [accountRow("instagram", "ig-1")] });
  const calls = stubFetch([
    { body: { id: "child-1" } },
    { body: { id: "child-2" } },
    { body: { id: "parent-1" } },
    { body: { id: "media-1" } },
  ]);

  const result = await instagramAdapter.publish({ ...igBase, kind: "carousel", media: [image, secondImage] });

  expect(result.providerPostId).toBe("media-1");
  expect(calls.map((call) => call.url)).toEqual([
    `${GRAPH}/ig-1/media`,
    `${GRAPH}/ig-1/media`,
    `${GRAPH}/ig-1/media`,
    `${GRAPH}/ig-1/media_publish`,
  ]);
  expect(formBody(calls[0].init)).toEqual({ is_carousel_item: "true", image_url: image.url });
  expect(formBody(calls[1].init)).toEqual({ is_carousel_item: "true", image_url: secondImage.url });
  expect(formBody(calls[2].init)).toEqual({
    media_type: "CAROUSEL",
    children: "child-1,child-2",
    caption: "Hello",
  });
  expect(formBody(calls[3].init)).toEqual({ creation_id: "parent-1" });
});

it("rejects an Instagram carousel with fewer than two items", async () => {
  mockDb({ accounts: [accountRow("instagram", "ig-1")] });

  await expect(instagramAdapter.publish({ ...igBase, kind: "carousel", media: [image] }))
    .rejects.toMatchObject({ name: "StudioError", status: 400 });
});

it("rejects an Instagram post without media", async () => {
  mockDb({ accounts: [accountRow("instagram", "ig-1")] });

  await expect(instagramAdapter.publish(igBase))
    .rejects.toMatchObject({ name: "StudioError", status: 400 });
});

it("reads Facebook post insights through the account that published it", async () => {
  const { accountQuery, targetQuery } = mockDb({
    targets: [targetRow("facebook", "post-1", "page-1")],
    accounts: [accountRow("facebook", "page-1")],
  });
  const calls = stubFetch([{
    body: {
      data: [
        { name: "post_impressions", period: "lifetime", values: [{ value: 10 }] },
        { name: "post_impressions_unique", period: "lifetime", values: [{ value: 7 }] },
        { name: "post_reactions_by_type_total", period: "lifetime", values: [{ value: { like: 2, love: 1 } }] },
        { name: "post_comments", period: "lifetime", values: [{ value: 1 }] },
        { name: "post_shares", period: "lifetime", values: [{ value: 3 }] },
      ],
    },
  }]);

  await expect(facebookEngagement.analytics(
    { providerPostId: "post-1", publishedAt: "2026-12-09T10:00:00.000Z" },
    "post",
  )).resolves.toEqual({ impressions: 10, reach: 7, likes: 3, comments: 1, shares: 3 });
  expect(calls[0].url).toBe(
    `${GRAPH}/post-1/insights?metric=post_impressions,post_impressions_unique,post_reactions_by_type_total,post_comments,post_shares`,
  );
  expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer access-token");

  const targetWhere = querySql(targetQuery.where.mock.calls[0][0]);
  expect(targetWhere.params).toEqual(["post-1", "facebook", "direct"]);
  expect(targetQuery.limit).toHaveBeenCalledWith(1);
  const accountWhere = querySql(accountQuery.where.mock.calls[0][0]);
  expect(accountWhere.params).toEqual(["direct", "facebook", "page-1"]);
});

it("reads Instagram reel insights with the media metric set", async () => {
  mockDb({
    targets: [targetRow("instagram", "media-1", "ig-1")],
    accounts: [accountRow("instagram", "ig-1")],
  });
  const calls = stubFetch([{
    body: {
      data: [
        { name: "reach", values: [{ value: 9 }] },
        { name: "likes", values: [{ value: 4 }] },
        { name: "comments", values: [{ value: 1 }] },
        { name: "shares", values: [{ value: 2 }] },
        { name: "saved", values: [{ value: 1 }] },
        { name: "views", values: [{ value: 20 }] },
      ],
    },
  }]);

  await expect(instagramEngagement.analytics(
    { providerPostId: "media-1", publishedAt: "2026-12-09T10:00:00.000Z" },
    "reel",
  )).resolves.toEqual({ reach: 9, likes: 4, comments: 1, shares: 2, saves: 1, impressions: 20 });
  expect(calls[0].url).toBe(`${GRAPH}/media-1/insights?metric=reach,likes,comments,shares,saved,views`);
});

it("throws when Meta returns no usable post metrics", async () => {
  mockDb({
    targets: [targetRow("instagram", "media-1", "ig-1")],
    accounts: [accountRow("instagram", "ig-1")],
  });
  stubFetch([{ body: { data: [{ name: "reach", values: [{ value: null }] }] } }]);

  const error = await instagramEngagement.analytics(
    { providerPostId: "media-1", publishedAt: "2026-12-09T10:00:00.000Z" },
    "post",
  ).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ name: "StudioError", status: 502 });
  expect((error as Error).message).toContain("metrics");
});

it("reads Facebook comments into the inbox", async () => {
  mockDb({ accounts: [accountRow("facebook", "page-1")] });
  const created = "2026-12-09T10:00:00.000Z";
  const calls = stubFetch([{
    body: {
      data: [{
        id: "comment-1",
        message: "Nice post",
        created_time: created,
        from: { name: "Ada", id: "u1" },
        parent: { id: "post-1" },
        permalink_url: "https://www.facebook.com/page-1/posts/1",
      }],
    },
  }]);

  const records = await facebookEngagement.listInbox({
    since: "2026-12-01T00:00:00.000Z",
    account: { externalId: "page-1" },
    posts: [{ providerPostId: "post-1", kind: "post" }],
  });

  expect(records).toEqual([{
    externalId: "comment-1",
    kind: "comment",
    authorName: "Ada",
    authorAvatar: null,
    body: "Nice post",
    permalink: "https://www.facebook.com/page-1/posts/1",
    parentExternalId: "post-1",
    receivedAt: created,
  }]);
  expect(calls[0].url).toBe(
    `${GRAPH}/post-1/comments?fields=id,message,created_time,from,parent,permalink_url&filter=stream&limit=100`,
  );
});

it("reads Instagram comments into the inbox", async () => {
  mockDb({ accounts: [accountRow("instagram", "ig-1")] });
  const created = "2026-12-09T10:00:00.000Z";
  const calls = stubFetch([{
    body: {
      data: [{
        id: "comment-2",
        text: "Love it",
        username: "ada",
        timestamp: created,
        parent_id: "media-1",
        from: { id: "u2", username: "ada", profile_pic_url: "https://img.example/ada.png" },
      }],
    },
  }]);

  const records = await instagramEngagement.listInbox({
    since: "2026-12-01T00:00:00.000Z",
    account: { externalId: "ig-1" },
    posts: [{ providerPostId: "media-1", kind: "post" }],
  });

  expect(records).toEqual([{
    externalId: "comment-2",
    kind: "comment",
    authorName: "ada",
    authorAvatar: "https://img.example/ada.png",
    body: "Love it",
    permalink: null,
    parentExternalId: "media-1",
    receivedAt: created,
  }]);
  expect(calls[0].url).toBe(`${GRAPH}/media-1/comments?fields=id,text,username,timestamp,parent_id,from`);
});

function inboxItem(externalId: string, parentExternalId: string): InboxRecord {
  return {
    externalId,
    kind: "comment",
    authorName: "Ada",
    body: "hi",
    permalink: null,
    parentExternalId,
    receivedAt: "2026-12-09T10:00:00.000Z",
  };
}

it("replies to a Facebook comment on its comments edge", async () => {
  mockDb({
    targets: [targetRow("facebook", "post-1", "page-1")],
    accounts: [accountRow("facebook", "page-1")],
  });
  const calls = stubFetch([{ body: { id: "reply-1" } }]);

  await facebookEngagement.reply!(inboxItem("comment-1", "post-1"), "Thanks!");

  expect(calls[0].url).toBe(`${GRAPH}/comment-1/comments`);
  expect(calls[0].init?.method).toBe("POST");
  expect(formBody(calls[0].init)).toEqual({ message: "Thanks!" });
});

it("replies to an Instagram comment on its replies edge", async () => {
  mockDb({
    targets: [targetRow("instagram", "media-1", "ig-1")],
    accounts: [accountRow("instagram", "ig-1")],
  });
  const calls = stubFetch([{ body: { id: "reply-1" } }]);

  await instagramEngagement.reply!(inboxItem("comment-2", "media-1"), "Thanks!");

  expect(calls[0].url).toBe(`${GRAPH}/comment-2/replies`);
  expect(formBody(calls[0].init)).toEqual({ message: "Thanks!" });
});

it("registers the Meta publishing adapters but not engagement until its scopes exist", async () => {
  const { getAdapter, getEngagementAdapter, resetAdapters, resetEngagementAdapters } = await import("../registry");
  const { registerDirectAdapters } = await import("./registry");
  const { youtubeEngagement } = await import("./youtube");
  resetAdapters();
  resetEngagementAdapters();

  registerDirectAdapters();

  expect(getAdapter("direct", "facebook")).toBe(metaAdapters.facebook);
  expect(getAdapter("direct", "instagram")).toBe(metaAdapters.instagram);
  // Comment reads/replies need pages_manage_engagement / instagram_manage_comments,
  // which the configured Meta app does not request yet.
  expect(getEngagementAdapter("direct", "facebook")).toBeNull();
  expect(getEngagementAdapter("direct", "instagram")).toBeNull();
  expect(getEngagementAdapter("direct", "youtube")).toBe(youtubeEngagement);
  expect(facebookAdapter.supports("facebook", "story")).toBe(true);
  expect(instagramAdapter.supports("instagram", "carousel")).toBe(true);
  expect(facebookAdapter.supports("instagram", "post")).toBe(false);
});
