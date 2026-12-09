import { afterEach, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { socialAccounts, socialPostTargets } from "@/lib/db/schema";
import type { PublishInput } from "../types";
import { youtubeAdapter, youtubeEngagement, youtubeVideoMetadata } from "./youtube";

vi.mock("server-only", () => ({}));

const { ensureFreshToken } = vi.hoisted(() => ({ ensureFreshToken: vi.fn(async () => "access-token") }));
vi.mock("./base", () => ({ ensureFreshToken }));

vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(getDb).mockReset();
  ensureFreshToken.mockClear();
});

it("builds YouTube video metadata from the target", () => {
  expect(youtubeVideoMetadata({
    targetId: "t1", platform: "youtube", kind: "video", text: "Description", title: "My title", options: { privacy: "public", tags: ["health"] },
    media: [{ id: "m1", url: "https://media.example/v.mp4", type: "video/mp4", alt: "" }],
    account: { provider: "direct", connectedAccountId: "yt-1", externalId: "yt-1" },
  })).toEqual({
    snippet: { title: "My title", description: "Description", tags: ["health"] },
    status: { privacyStatus: "public", selfDeclaredMadeForKids: false },
  });
});

it("defaults to private and requires a video", () => {
  const base = { targetId: "t1", platform: "youtube" as const, kind: "video" as const, text: "x", options: {}, account: { provider: "direct" as const, connectedAccountId: "yt-1", externalId: "yt-1" } };
  expect(() => youtubeVideoMetadata({ ...base, media: [] })).toThrow("YouTube needs a video.");
  expect(youtubeVideoMetadata({ ...base, media: [{ id: "m1", url: "https://media.example/v.mp4", type: "video/mp4", alt: "" }] }).status.privacyStatus).toBe("private");
});

const accountRow = {
  id: "a1",
  platform: "youtube",
  provider: "direct",
  connected_account_id: "yt-1",
  external_id: "yt-1",
  display_name: "My channel",
  username: null,
  avatar_url: null,
  status: "connected",
  access_token_ciphertext: "v1.token",
  refresh_token_ciphertext: null,
  token_expires_at: null,
  metadata: {},
};

const input: PublishInput = {
  targetId: "t1",
  platform: "youtube",
  kind: "video",
  text: "Description",
  title: "My title",
  options: { privacy: "public" },
  media: [{ id: "m1", url: "https://media.example/v.mp4", type: "video/mp4", alt: "" }],
  account: { provider: "direct", connectedAccountId: "yt-1", externalId: "yt-1" },
};

/** Fakes the drizzle chain the adapter uses: select().from(table).where(...).limit(n). */
function mockDb(rows: { accounts?: unknown[]; targets?: unknown[] }) {
  vi.mocked(getDb).mockReturnValue({
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => {
            if (table === socialPostTargets) return rows.targets ?? [];
            if (table === socialAccounts) return rows.accounts ?? [];
            return [];
          },
        }),
      }),
    }),
  } as never);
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

it("uploads the video and returns the YouTube id", async () => {
  mockDb({ accounts: [accountRow] });
  const calls = stubFetch([
    { headers: { location: "https://upload.example/session" } },
    { bytes: "video-bytes" },
    { body: { id: "vid123" } },
  ]);

  const result = await youtubeAdapter.publish(input);

  expect(result).toEqual({
    providerPostId: "vid123",
    url: "https://www.youtube.com/watch?v=vid123",
    publishedAt: expect.any(String),
  });
  expect(ensureFreshToken).toHaveBeenCalledWith(expect.objectContaining({
    id: "a1", platform: "youtube", externalId: "yt-1", accessTokenCiphertext: "v1.token",
  }));
  expect(calls[0].url).toBe("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status");
  expect(calls[0].init?.method).toBe("POST");
  expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer access-token");
  expect(JSON.parse(String(calls[0].init?.body))).toEqual(youtubeVideoMetadata(input));
  expect(calls[1].url).toBe("https://media.example/v.mp4");
  expect(calls[2].url).toBe("https://upload.example/session");
  expect(calls[2].init?.method).toBe("PUT");
  expect(new Headers(calls[2].init?.headers).get("content-type")).toBe("video/mp4");
  expect(new TextDecoder().decode(calls[2].init?.body as ArrayBuffer)).toBe("video-bytes");
});

it("maps a rejected token to a reconnect error without leaking it", async () => {
  mockDb({ accounts: [accountRow] });
  stubFetch([{ status: 401, body: { error: { message: "Invalid credentials" } } }]);

  const error = await youtubeAdapter.publish(input).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ name: "StudioError", status: 401 });
  expect((error as Error).message).toContain("Reconnect this account");
  expect((error as Error).message).not.toContain("access-token");
});

it("maps an unreadable media file to a retryable error", async () => {
  mockDb({ accounts: [accountRow] });
  stubFetch([{ headers: { location: "https://upload.example/session" } }, { status: 404 }]);

  await expect(youtubeAdapter.publish(input)).rejects.toMatchObject({ name: "StudioError", status: 502 });
});

it("reads video statistics through the account that published it", async () => {
  mockDb({ targets: [{ accountId: "a1" }], accounts: [accountRow] });
  const calls = stubFetch([{
    body: { items: [{ statistics: { viewCount: "10", likeCount: "2", commentCount: "1" } }] },
  }]);

  await expect(youtubeEngagement.analytics(
    { providerPostId: "vid123", publishedAt: "2026-12-09T10:00:00.000Z" },
    "video",
  )).resolves.toEqual({ impressions: 10, likes: 2, comments: 1 });
  expect(calls[0].url).toBe("https://www.googleapis.com/youtube/v3/videos?part=statistics&id=vid123");
  expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer access-token");
});

it("registers the YouTube adapters under direct:youtube", async () => {
  const { getAdapter, getEngagementAdapter, resetAdapters, resetEngagementAdapters } = await import("../registry");
  const { registerDirectAdapters } = await import("./registry");
  resetAdapters();
  resetEngagementAdapters();

  registerDirectAdapters();

  expect(getAdapter("direct", "youtube")).toBe(youtubeAdapter);
  expect(getEngagementAdapter("direct", "youtube")).toBe(youtubeEngagement);
});
