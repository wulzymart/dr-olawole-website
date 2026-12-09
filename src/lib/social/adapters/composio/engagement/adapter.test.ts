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

it("reads the inbox once per post and meters each read", async () => {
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
  expect(records.map((record) => record.externalId)).toEqual(["c1", "c1"]);
  expect(meter).toHaveBeenCalledTimes(2);
});
