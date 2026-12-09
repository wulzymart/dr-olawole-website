import { afterEach, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { socialPostTargets } from "@/lib/db/schema";
import { querySql, stubRows } from "@/lib/db/test-query";
import type { PublishInput } from "../types";
import { tiktokAdapter, tiktokEngagement, tiktokPhotoParams, tiktokVideoParams } from "./tiktok";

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
  platform: "tiktok",
  kind: "video",
  text: "My clip",
  title: "My title",
  options: {},
  media: [{ id: "m1", url: "https://media.example/clip.mp4", type: "video/mp4", alt: "" }],
  account: { provider: "direct", connectedAccountId: "tt-1", externalId: "tt-1" },
};

const image = { id: "m2", url: "https://media.example/pic.png", type: "image/png", alt: "" };
const secondImage = { id: "m3", url: "https://media.example/two.png", type: "image/png", alt: "" };

it("builds the exact video init params, defaulting to private", () => {
  expect(tiktokVideoParams(input)).toEqual({
    post_info: { title: "My title", privacy_level: "SELF_ONLY" },
    source_info: { source: "PULL_FROM_URL", video_url: "https://media.example/clip.mp4" },
  });
});

it("honors an explicit privacy level and falls back to the body for the title", () => {
  expect(tiktokVideoParams({
    ...input,
    title: undefined,
    options: { privacy_level: "PUBLIC_TO_EVERYONE" },
  })).toEqual({
    post_info: { title: "My clip", privacy_level: "PUBLIC_TO_EVERYONE" },
    source_info: { source: "PULL_FROM_URL", video_url: "https://media.example/clip.mp4" },
  });
});

it("builds the photo init params from the image URLs", () => {
  expect(tiktokPhotoParams({ ...input, kind: "post", media: [image, secondImage] })).toEqual({
    post_info: { title: "My title", description: "My clip", privacy_level: "SELF_ONLY" },
    source_info: {
      source: "PULL_FROM_URL",
      photo_cover_index: 0,
      photo_images: ["https://media.example/pic.png", "https://media.example/two.png"],
    },
    post_mode: "DIRECT_POST",
    media_type: "PHOTO",
  });
});

it("rejects a text-only post", () => {
  expect(() => tiktokVideoParams({ ...input, media: [] })).toThrow("TikTok needs a video.");
  expect(() => tiktokPhotoParams({ ...input, kind: "post", media: [] })).toThrow("TikTok needs an image.");
});

const accountRow = {
  id: "a1",
  platform: "tiktok",
  provider: "direct",
  connected_account_id: "tt-1",
  external_id: "tt-1",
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

const ok = { error: { code: "ok", message: "" } };

it("initializes a video publish and polls until the post id exists", async () => {
  const { accountQuery } = mockDb({ accounts: [accountRow] });
  const calls = stubFetch([
    { body: { data: { publish_id: "p1" }, ...ok } },
    { body: { data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: [12345] }, ...ok } },
  ]);

  const result = await tiktokAdapter.publish(input);

  expect(result).toEqual({ providerPostId: "12345", publishedAt: expect.any(String) });
  expect(calls.map((call) => call.url)).toEqual([
    "https://open.tiktokapis.com/v2/post/publish/video/init/",
    "https://open.tiktokapis.com/v2/post/publish/status/fetch/",
  ]);
  expect(calls[0].init?.method).toBe("POST");
  const headers = new Headers(calls[0].init?.headers);
  expect(headers.get("authorization")).toBe("Bearer access-token");
  expect(headers.get("content-type")).toBe("application/json; charset=UTF-8");
  expect(JSON.parse(String(calls[0].init?.body))).toEqual(tiktokVideoParams(input));
  expect(JSON.parse(String(calls[1].init?.body))).toEqual({ publish_id: "p1" });
  expect(ensureFreshToken).toHaveBeenCalledWith(expect.objectContaining({
    id: "a1", platform: "tiktok", externalId: "tt-1", accessTokenCiphertext: "v1.token",
  }));

  // The account lookup is pinned: provider, platform and connected account id.
  const where = querySql(accountQuery.where.mock.calls[0][0]);
  expect(where.params).toEqual(["direct", "tiktok", "tt-1"]);
});

it("publishes a photo post through the content endpoint", async () => {
  mockDb({ accounts: [accountRow] });
  const calls = stubFetch([
    { body: { data: { publish_id: "p2" }, ...ok } },
    { body: { data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["99"] }, ...ok } },
  ]);

  const result = await tiktokAdapter.publish({ ...input, kind: "post", media: [image, secondImage] });

  expect(result).toEqual({ providerPostId: "99", publishedAt: expect.any(String) });
  expect(calls[0].url).toBe("https://open.tiktokapis.com/v2/post/publish/content/init/");
  expect(JSON.parse(String(calls[0].init?.body)))
    .toEqual(tiktokPhotoParams({ ...input, kind: "post", media: [image, secondImage] }));
});

it("maps a rejected token to a reconnect error without leaking it", async () => {
  mockDb({ accounts: [accountRow] });
  stubFetch([{ status: 401, body: { error: { code: "access_token_invalid", message: "Invalid token" } } }]);

  const error = await tiktokAdapter.publish(input).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ name: "StudioError", status: 401 });
  expect((error as Error).message).toContain("Reconnect this account");
  expect((error as Error).message).not.toContain("access-token");
});

it("maps an error code carried by a 200 response", async () => {
  mockDb({ accounts: [accountRow] });
  stubFetch([{ body: { error: { code: "access_token_invalid", message: "Expired" } } }]);

  await expect(tiktokAdapter.publish(input))
    .rejects.toMatchObject({ name: "StudioError", status: 401 });
});

it("maps an internal error carried by a 200 response to a retryable error", async () => {
  mockDb({ accounts: [accountRow] });
  stubFetch([{ body: { error: { code: "internal_error", message: "Boom" } } }]);

  await expect(tiktokAdapter.publish(input))
    .rejects.toMatchObject({ name: "StudioError", status: 502 });
});

it("maps a rate limit to a retryable error", async () => {
  mockDb({ accounts: [accountRow] });
  stubFetch([{ body: { error: { code: "rate_limit_exceeded", message: "Too many requests" } } }]);

  await expect(tiktokAdapter.publish(input))
    .rejects.toMatchObject({ name: "StudioError", status: 429 });
});

it("maps a failed publish status to a retryable error", async () => {
  mockDb({ accounts: [accountRow] });
  stubFetch([
    { body: { data: { publish_id: "p1" }, ...ok } },
    { body: { data: { status: "FAILED", fail_reason: "video format not supported" }, ...ok } },
  ]);

  const error = await tiktokAdapter.publish(input).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ name: "StudioError", status: 502 });
  expect((error as Error).message).toContain("video format not supported");
});

it("reads post analytics through the account that published it", async () => {
  const { accountQuery, targetQuery } = mockDb({
    targets: [{
      id: "t1", platform: "tiktok", providerPostId: "12345",
      publishedAt: "2026-12-09T10:00:00.000Z", connectedAccountId: "tt-1", externalId: "tt-1",
    }],
    accounts: [accountRow],
  });
  const calls = stubFetch([{
    body: {
      data: { videos: [{ id: "12345", like_count: 2, comment_count: 1, share_count: 3, view_count: 10 }] },
      ...ok,
    },
  }]);

  await expect(tiktokEngagement.analytics(
    { providerPostId: "12345", publishedAt: "2026-12-09T10:00:00.000Z" },
    "video",
  )).resolves.toEqual({ likes: 2, comments: 1, shares: 3, impressions: 10 });
  expect(calls[0].url).toBe(
    "https://open.tiktokapis.com/v2/video/query/?fields=id,title,video_description,create_time,share_url,like_count,comment_count,share_count,view_count",
  );
  expect(calls[0].init?.method).toBe("POST");
  expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer access-token");
  expect(JSON.parse(String(calls[0].init?.body))).toEqual({ filters: { video_ids: ["12345"] } });

  // The target lookup is pinned: provider post id, platform and direct provider, newest first.
  const targetWhere = querySql(targetQuery.where.mock.calls[0][0]);
  expect(targetWhere.params).toEqual(["12345", "tiktok", "direct"]);
  expect(targetQuery.limit).toHaveBeenCalledWith(1);

  // The account lookup is pinned too.
  const accountWhere = querySql(accountQuery.where.mock.calls[0][0]);
  expect(accountWhere.params).toEqual(["direct", "tiktok", "tt-1"]);
});

it("throws when TikTok returns no usable post metrics", async () => {
  mockDb({
    targets: [{
      id: "t1", platform: "tiktok", providerPostId: "12345",
      publishedAt: "2026-12-09T10:00:00.000Z", connectedAccountId: "tt-1", externalId: "tt-1",
    }],
    accounts: [accountRow],
  });
  stubFetch([{ body: { data: { videos: [{ id: "12345", like_count: null }] }, ...ok } }]);

  const error = await tiktokEngagement.analytics(
    { providerPostId: "12345", publishedAt: "2026-12-09T10:00:00.000Z" },
    "video",
  ).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ name: "StudioError", status: 502 });
  expect((error as Error).message).toContain("metrics");
});

it("reads the account's published videos into history", async () => {
  mockDb({ accounts: [accountRow] });
  const calls = stubFetch([{
    body: {
      data: {
        videos: [{
          id: "12345",
          video_description: "Old clip",
          share_url: "https://www.tiktok.com/@me/video/12345",
          create_time: 1_765_000_000,
          like_count: 2,
          comment_count: 1,
          share_count: 3,
          view_count: 10,
        }],
      },
      ...ok,
    },
  }]);

  await expect(tiktokEngagement.listHistory!({ account: { externalId: "tt-1" } })).resolves.toEqual([{
    externalId: "12345",
    body: "Old clip",
    permalink: "https://www.tiktok.com/@me/video/12345",
    publishedAt: new Date(1_765_000_000 * 1000).toISOString(),
    metrics: { likes: 2, comments: 1, shares: 3, impressions: 10 },
  }]);
  expect(calls[0].url).toBe(
    "https://open.tiktokapis.com/v2/video/list/?fields=id,title,video_description,create_time,share_url,like_count,comment_count,share_count,view_count",
  );
  expect(JSON.parse(String(calls[0].init?.body))).toEqual({ max_count: 20 });
});

it("registers the TikTok adapters under direct:tiktok", async () => {
  const { getAdapter, getEngagementAdapter, resetAdapters, resetEngagementAdapters } = await import("../registry");
  const { registerDirectAdapters } = await import("./registry");
  resetAdapters();
  resetEngagementAdapters();

  registerDirectAdapters();

  expect(getAdapter("direct", "tiktok")).toBe(tiktokAdapter);
  expect(getEngagementAdapter("direct", "tiktok")).toBe(tiktokEngagement);
  expect(tiktokAdapter.supports("tiktok", "video")).toBe(true);
  expect(tiktokAdapter.supports("tiktok", "post")).toBe(true);
  expect(tiktokAdapter.supports("tiktok", "story")).toBe(false);
  expect(tiktokAdapter.supports("x", "video")).toBe(false);
});
