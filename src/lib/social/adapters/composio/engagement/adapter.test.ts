import { beforeEach, expect, it, vi } from "vitest";
import { makeComposioEngagementAdapter } from "./adapter";
import { composioRequest } from "../client";
import { COMPOSIO_TOOLS } from "../tools";
import { recordProviderCall } from "../usage";

vi.mock("server-only", () => ({}));
vi.mock("../client", () => ({ composioRequest: vi.fn() }));
vi.mock("../usage", () => ({ recordProviderCall: vi.fn(async () => undefined) }));

const request = vi.mocked(composioRequest);
const meter = vi.mocked(recordProviderCall);

const result = { providerPostId: "m1", publishedAt: "2026-12-08T10:00:00.000Z" };

function sentArguments(index = 0): Record<string, unknown> {
  const init = request.mock.calls[index][1];
  return JSON.parse(String(init?.body)).arguments as Record<string, unknown>;
}

beforeEach(() => vi.clearAllMocks());

it("reads the kind's insight mapping, unwraps the envelope and meters once", async () => {
  request.mockResolvedValueOnce({ data: { data: [{ name: "reach", values: [{ value: 42 }] }] } });

  const metrics = await makeComposioEngagementAdapter("instagram").analytics(result, "reel");

  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe(`/tools/execute/${COMPOSIO_TOOLS.instagram.mediaInsights}`);
  expect(request.mock.calls[0][1]).toMatchObject({ method: "POST" });
  expect(sentArguments()).toEqual({ ig_media_id: "m1", metric: "reach,likes,comments,shares,saved,views" });
  expect(metrics).toEqual({ reach: 42 });
  expect(meter).toHaveBeenCalledTimes(1);
  expect(meter).toHaveBeenCalledWith("composio");
});

it("picks the mapping for the target kind", async () => {
  request.mockResolvedValue({ data: { data: [] } });

  await makeComposioEngagementAdapter("instagram").analytics(result, "story");

  expect(sentArguments().metric).toBe("reach,replies,shares,views");
});

it("throws a clear error for an unmapped kind", async () => {
  await expect(makeComposioEngagementAdapter("instagram").analytics(result, "document"))
    .rejects.toThrow("No Composio engagement mapping for instagram document.");
  expect(request).not.toHaveBeenCalled();
  expect(meter).not.toHaveBeenCalled();
});

it("reads the inbox once per post and dedupes the records", async () => {
  request.mockResolvedValue({
    data: { data: [{ id: "c1", text: "hi", username: "ada", timestamp: "2026-12-01T10:00:00Z" }] },
  });

  const records = await makeComposioEngagementAdapter("instagram").listInbox({
    since: "2026-11-24T00:00:00.000Z",
    account: { externalId: "ig-1" },
    posts: [{ providerPostId: "p1", kind: "post" }, { providerPostId: "p2", kind: "reel" }],
  });

  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0][0]).toBe(`/tools/execute/${COMPOSIO_TOOLS.instagram.listComments}`);
  expect(sentArguments(1)).toMatchObject({ ig_media_id: "p2" });
  expect(records.map((record) => record.externalId)).toEqual(["c1"]);
  expect(meter).toHaveBeenCalledTimes(2);
});

it("reads an account-scoped inbox once per account, even with no posts", async () => {
  request.mockResolvedValue({ data: { data: [] } });
  const adapter = makeComposioEngagementAdapter("x");

  await adapter.listInbox({
    since: "2026-11-24T00:00:00.000Z",
    account: { externalId: "u1" },
    posts: [{ providerPostId: "p1", kind: "post" }, { providerPostId: "p2", kind: "post" }],
  });
  expect(request).toHaveBeenCalledTimes(1);

  await adapter.listInbox({
    since: "2026-11-24T00:00:00.000Z",
    account: { externalId: "u1" },
    posts: [],
  });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][0]).toBe(`/tools/execute/${COMPOSIO_TOOLS.x.listMentions}`);
  expect(meter).toHaveBeenCalledTimes(2);
});

it("reads account-level metrics from the account mapping", async () => {
  request.mockResolvedValueOnce({ data: { data: [{ name: "follower_count", total_value: { value: 321 } }] } });

  const metrics = await makeComposioEngagementAdapter("instagram").accountAnalytics?.(result);

  expect(request.mock.calls[0][0]).toBe(`/tools/execute/${COMPOSIO_TOOLS.instagram.userInsights}`);
  expect(sentArguments()).toMatchObject({ ig_user_id: "m1", metric: "follower_count" });
  expect(metrics).toEqual({ followers: 321 });
  expect(meter).toHaveBeenCalledTimes(1);
});

it("makes no provider call for a platform without an account mapping", async () => {
  await expect(makeComposioEngagementAdapter("linkedin").accountAnalytics?.(result))
    .rejects.toThrow("No Composio account insight mapping for linkedin.");
  expect(request).not.toHaveBeenCalled();
  expect(meter).not.toHaveBeenCalled();
});

it("reads the platform's published history and meters it", async () => {
  request.mockResolvedValueOnce({
    data: {
      data: [{
        id: "t1",
        text: "hello",
        created_at: "2026-12-01T10:00:00.000Z",
        public_metrics: { like_count: 3, reply_count: 1, retweet_count: 2, impression_count: 10 },
      }],
    },
  });

  const records = await makeComposioEngagementAdapter("x").listHistory?.({ account: { externalId: "u1" } });

  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe(`/tools/execute/${COMPOSIO_TOOLS.x.listPosts}`);
  expect(sentArguments()).toMatchObject({ id: "u1" });
  expect(records).toEqual([{
    externalId: "t1",
    body: "hello",
    permalink: "https://x.com/i/status/t1",
    publishedAt: "2026-12-01T10:00:00.000Z",
    metrics: { impressions: 10, likes: 3, comments: 1, shares: 2 },
  }]);
  expect(meter).toHaveBeenCalledTimes(1);
  expect(meter).toHaveBeenCalledWith("composio");
});

it("returns an empty history for a platform without a history tool", async () => {
  const records = await makeComposioEngagementAdapter("linkedin").listHistory?.({ account: { externalId: "li-1" } });

  expect(records).toEqual([]);
  expect(request).not.toHaveBeenCalled();
  expect(meter).not.toHaveBeenCalled();
});

it("makes no history provider call without a platform account id", async () => {
  const records = await makeComposioEngagementAdapter("x").listHistory?.({ account: { externalId: null } });

  expect(records).toEqual([]);
  expect(request).not.toHaveBeenCalled();
  expect(meter).not.toHaveBeenCalled();
});
