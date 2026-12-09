import { afterEach, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { socialPostTargets } from "@/lib/db/schema";
import { querySql, stubRows } from "@/lib/db/test-query";
import type { PublishInput } from "../types";
import { linkedinAdapter, linkedinEngagement, linkedinPostPayload } from "./linkedin";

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
  platform: "linkedin",
  kind: "post",
  text: "Hello",
  options: {},
  media: [],
  account: { provider: "direct", connectedAccountId: "acct-1", externalId: "acct-1" },
};

const image = { id: "m1", url: "https://media.example/pic.png", type: "image/png", alt: "" };

it("builds the LinkedIn post payload from the target", () => {
  expect(linkedinPostPayload(input)).toEqual({
    author: "urn:li:person:acct-1",
    commentary: "Hello",
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED" },
  });
});

it("requires a member id on the account", () => {
  const base = { ...input, account: { ...input.account, externalId: null } };
  expect(() => linkedinPostPayload(base)).toThrow("Reconnect this account to keep publishing.");
  expect(() => linkedinPostPayload(base)).toThrow(expect.objectContaining({ name: "StudioError", status: 409 }));
});

it("references uploaded media in the documented shape", () => {
  expect(linkedinPostPayload({ ...input, media: [image] }, ["urn:li:image:abc"])).toEqual({
    author: "urn:li:person:acct-1",
    commentary: "Hello",
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED" },
    content: { media: { id: "urn:li:image:abc" } },
  });
  expect(linkedinPostPayload({ ...input, media: [image, { ...image, id: "m2" }] }, ["urn:li:image:a", "urn:li:image:b"]))
    .toMatchObject({ content: { multiImage: { images: [{ id: "urn:li:image:a" }, { id: "urn:li:image:b" }] } } });
});

const accountRow = {
  id: "a1",
  platform: "linkedin",
  provider: "direct",
  connected_account_id: "acct-1",
  external_id: "acct-1",
  display_name: "My profile",
  username: null,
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

it("publishes a text post and reads the id from x-restli-id", async () => {
  const { accountQuery } = mockDb({ accounts: [accountRow] });
  const calls = stubFetch([{ status: 201, headers: { "x-restli-id": "urn:li:share:123" } }]);

  const result = await linkedinAdapter.publish(input);

  expect(result).toEqual({
    providerPostId: "urn:li:share:123",
    url: "https://www.linkedin.com/feed/update/urn:li:share:123/",
    publishedAt: expect.any(String),
  });
  expect(ensureFreshToken).toHaveBeenCalledWith(expect.objectContaining({
    id: "a1", platform: "linkedin", externalId: "acct-1", accessTokenCiphertext: "v1.token",
  }));
  expect(calls[0].url).toBe("https://api.linkedin.com/rest/posts");
  expect(calls[0].init?.method).toBe("POST");
  const headers = new Headers(calls[0].init?.headers);
  expect(headers.get("authorization")).toBe("Bearer access-token");
  expect(headers.get("linkedin-version")).toBe("202610");
  expect(headers.get("x-restli-protocol-version")).toBe("2.0.0");
  expect(headers.get("content-type")).toBe("application/json");
  expect(JSON.parse(String(calls[0].init?.body))).toEqual(linkedinPostPayload(input));

  // The account lookup is pinned: provider, platform and connected account id.
  const where = querySql(accountQuery.where.mock.calls[0][0]);
  expect(where.params).toEqual(["direct", "linkedin", "acct-1"]);
  expect(where.sql).toContain('"social_accounts"."provider"');
  expect(where.sql).toContain('"social_accounts"."platform"');
  expect(where.sql).toContain('"social_accounts"."connected_account_id"');
  expect(accountQuery.limit).toHaveBeenCalledWith(1);
});

it("uploads an image before publishing and attaches its asset urn", async () => {
  mockDb({ accounts: [accountRow] });
  const calls = stubFetch([
    { bytes: "image-bytes" },
    { body: { value: { uploadUrl: "https://upload.linkedin.example/img", image: "urn:li:image:abc" } } },
    {},
    { status: 201, headers: { "x-restli-id": "urn:li:share:456" } },
  ]);

  await linkedinAdapter.publish({ ...input, media: [image] });

  expect(calls[0].url).toBe("https://media.example/pic.png");
  expect(calls[1].url).toBe("https://api.linkedin.com/rest/images?action=initializeUpload");
  expect(calls[1].init?.method).toBe("POST");
  expect(JSON.parse(String(calls[1].init?.body))).toEqual({ initializeUploadRequest: { owner: "urn:li:person:acct-1" } });
  expect(calls[2].url).toBe("https://upload.linkedin.example/img");
  expect(calls[2].init?.method).toBe("PUT");
  expect(new Headers(calls[2].init?.headers).get("content-type")).toBe("image/png");
  expect(new TextDecoder().decode(calls[2].init?.body as ArrayBuffer)).toBe("image-bytes");
  expect(JSON.parse(String(calls[3].init?.body)).content).toEqual({ media: { id: "urn:li:image:abc" } });
});

it("maps a rejected token to a reconnect error without leaking it", async () => {
  mockDb({ accounts: [accountRow] });
  stubFetch([{ status: 401, body: { message: "Invalid access token", status: 401 } }]);

  const error = await linkedinAdapter.publish(input).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ name: "StudioError", status: 401 });
  expect((error as Error).message).toContain("Reconnect this account");
  expect((error as Error).message).not.toContain("access-token");
});

it("maps a rate limit to a retryable error", async () => {
  mockDb({ accounts: [accountRow] });
  stubFetch([{ status: 429, body: { message: "Slow down" } }]);

  await expect(linkedinAdapter.publish(input)).rejects.toMatchObject({ name: "StudioError", status: 429 });
});

it("reads member post analytics through the account that published it", async () => {
  const { accountQuery, targetQuery } = mockDb({
    targets: [{
      id: "t1", platform: "linkedin", providerPostId: "urn:li:share:123",
      publishedAt: "2026-12-09T10:00:00.000Z", connectedAccountId: "acct-1", externalId: "acct-1",
    }],
    accounts: [accountRow],
  });
  const calls = stubFetch([
    { body: { elements: [{ count: 99, metricType: "REACTION" }, { count: 10, metricType: "IMPRESSION", targetEntity: "urn:li:share:123" }], paging: { count: 10, start: 0 } } },
    { body: { elements: [{ count: 4, metricType: "MEMBERS_REACHED", targetEntity: "urn:li:share:123" }], paging: { count: 10, start: 0 } } },
    { body: { elements: [{ count: 2, metricType: "REACTION", targetEntity: "urn:li:share:123" }], paging: { count: 10, start: 0 } } },
    { body: { elements: [{ count: 1, metricType: "COMMENT", targetEntity: "urn:li:share:123" }], paging: { count: 10, start: 0 } } },
  ]);

  await expect(linkedinEngagement.analytics(
    { providerPostId: "urn:li:share:123", publishedAt: "2026-12-09T10:00:00.000Z" },
    "post",
  )).resolves.toEqual({ impressions: 10, reach: 4, likes: 2, comments: 1 });
  expect(calls.map((call) => call.url)).toEqual([
    "https://api.linkedin.com/rest/memberCreatorPostAnalytics?q=entity&entity=(share:urn%3Ali%3Ashare%3A123)&queryType=IMPRESSION&aggregation=TOTAL",
    "https://api.linkedin.com/rest/memberCreatorPostAnalytics?q=entity&entity=(share:urn%3Ali%3Ashare%3A123)&queryType=MEMBERS_REACHED&aggregation=TOTAL",
    "https://api.linkedin.com/rest/memberCreatorPostAnalytics?q=entity&entity=(share:urn%3Ali%3Ashare%3A123)&queryType=REACTION&aggregation=TOTAL",
    "https://api.linkedin.com/rest/memberCreatorPostAnalytics?q=entity&entity=(share:urn%3Ali%3Ashare%3A123)&queryType=COMMENT&aggregation=TOTAL",
  ]);
  expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer access-token");

  // The target lookup is pinned: provider post id, platform and direct provider, newest first.
  const targetWhere = querySql(targetQuery.where.mock.calls[0][0]);
  expect(targetWhere.params).toEqual(["urn:li:share:123", "linkedin", "direct"]);
  expect(targetWhere.sql).toContain('"social_post_targets"."provider_post_id"');
  expect(targetWhere.sql).toContain('"social_post_targets"."platform"');
  expect(targetWhere.sql).toContain('"social_accounts"."provider"');
  expect(targetQuery.limit).toHaveBeenCalledWith(1);

  // The account lookup is pinned too.
  const accountWhere = querySql(accountQuery.where.mock.calls[0][0]);
  expect(accountWhere.params).toEqual(["direct", "linkedin", "acct-1"]);
});

it("throws when LinkedIn returns no usable metric count", async () => {
  mockDb({
    targets: [{
      id: "t1", platform: "linkedin", providerPostId: "urn:li:share:123",
      publishedAt: "2026-12-09T10:00:00.000Z", connectedAccountId: "acct-1", externalId: "acct-1",
    }],
    accounts: [accountRow],
  });
  stubFetch(Array.from({ length: 4 }, () => ({
    body: { elements: [{ count: null, metricType: "IMPRESSION" }] },
  })));

  const error = await linkedinEngagement.analytics(
    { providerPostId: "urn:li:share:123", publishedAt: "2026-12-09T10:00:00.000Z" },
    "post",
  ).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ name: "StudioError", status: 502 });
  expect((error as Error).message).toContain("metrics");
});

it("reads comments into the inbox and replies on the post thread", async () => {
  const { accountQuery, targetQuery } = mockDb({
    targets: [{
      id: "t1", platform: "linkedin", providerPostId: "urn:li:share:123",
      publishedAt: "2026-12-09T10:00:00.000Z", connectedAccountId: "acct-1", externalId: "acct-1",
    }],
    accounts: [accountRow],
  });
  const created = Date.UTC(2026, 11, 9, 10);
  const calls = stubFetch([
    {
      body: {
        elements: [{
          $URN: "urn:li:comment:1",
          actor: "urn:li:person:xyz",
          object: "urn:li:share:123",
          message: { text: "Nice post" },
          created: { time: created },
        }],
      },
    },
    { status: 201 },
  ]);

  const records = await linkedinEngagement.listInbox({
    since: "2026-12-01T00:00:00.000Z",
    account: { externalId: "acct-1" },
    posts: [{ providerPostId: "urn:li:share:123", kind: "post" }],
  });
  expect(records).toEqual([{
    externalId: "urn:li:comment:1",
    kind: "comment",
    authorName: "LinkedIn member",
    body: "Nice post",
    permalink: "https://www.linkedin.com/feed/update/urn:li:share:123/",
    parentExternalId: "urn:li:share:123",
    receivedAt: new Date(created).toISOString(),
  }]);
  expect(calls[0].url).toBe("https://api.linkedin.com/rest/socialActions/urn%3Ali%3Ashare%3A123/comments");
  expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer access-token");
  const accountWhere = querySql(accountQuery.where.mock.calls[0][0]);
  expect(accountWhere.params).toEqual(["direct", "linkedin", "acct-1"]);

  await linkedinEngagement.reply!(records[0], "Thanks!");
  expect(calls[1].url).toBe("https://api.linkedin.com/rest/socialActions/urn%3Ali%3Ashare%3A123/comments");
  expect(calls[1].init?.method).toBe("POST");
  expect(JSON.parse(String(calls[1].init?.body))).toEqual({
    actor: "urn:li:person:acct-1",
    object: "urn:li:share:123",
    message: { text: "Thanks!" },
  });
  const targetWhere = querySql(targetQuery.where.mock.calls[0][0]);
  expect(targetWhere.params).toEqual(["urn:li:share:123", "linkedin", "direct"]);
});

it("registers LinkedIn publishing but not engagement until its scopes exist", async () => {
  const { getAdapter, getEngagementAdapter, resetAdapters, resetEngagementAdapters } = await import("../registry");
  const { registerDirectAdapters } = await import("./registry");
  const { youtubeEngagement } = await import("./youtube");
  resetAdapters();
  resetEngagementAdapters();

  registerDirectAdapters();

  expect(getAdapter("direct", "linkedin")).toBe(linkedinAdapter);
  // Analytics and comment reads need r_member_postAnalytics/r_member_social,
  // which the configured LinkedIn app does not request yet.
  expect(getEngagementAdapter("direct", "linkedin")).toBeNull();
  expect(getEngagementAdapter("direct", "youtube")).toBe(youtubeEngagement);
  expect(getEngagementAdapter("direct", "facebook")).toBeNull();
  expect(linkedinAdapter.supports("linkedin", "document")).toBe(true);
  expect(linkedinAdapter.supports("x", "post")).toBe(false);
});
