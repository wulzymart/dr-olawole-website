import { beforeEach, expect, it, vi } from "vitest";
import { ComposioAdapter } from ".";
import { COMPOSIO_TOOLS } from "./tools";
import { composioRequest } from "./client";
import { recordProviderCall } from "./usage";

vi.mock("server-only", () => ({}));
vi.mock("./client", () => ({ composioRequest: vi.fn() }));
vi.mock("./usage", () => ({ recordProviderCall: vi.fn(async () => undefined) }));

const request = vi.mocked(composioRequest);
const meter = vi.mocked(recordProviderCall);

const reel = {
  targetId: "t1", platform: "instagram" as const, kind: "reel" as const, text: "Hello", options: {},
  media: [{ id: "m1", url: "https://media.example/video.mp4", type: "video/mp4", alt: "" }],
  account: { provider: "composio" as const, connectedAccountId: "ca-1", externalId: "ig-1" },
};

beforeEach(() => vi.clearAllMocks());

it("runs a two-step mapping in order and meters each step", async () => {
  request
    .mockResolvedValueOnce({ data: { id: "container-9" } })
    .mockResolvedValueOnce({ data: { id: "media-7" } });

  const result = await new ComposioAdapter().publish(reel);

  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0][0]).toBe(`/tools/execute/${COMPOSIO_TOOLS.instagram.createContainer}`);
  expect(request.mock.calls[1][0]).toBe(`/tools/execute/${COMPOSIO_TOOLS.instagram.publish}`);
  expect(request.mock.calls[0][1]).toMatchObject({ method: "POST" });
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
    arguments: {
      ig_user_id: "ig-1", media_type: "REELS", video_url: "https://media.example/video.mp4", caption: "Hello",
    },
    connected_account_id: "ca-1",
  });
  expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
    arguments: { ig_user_id: "ig-1", creation_id: "container-9" },
    connected_account_id: "ca-1",
  });
  expect(meter).toHaveBeenCalledTimes(2);
  expect(meter).toHaveBeenNthCalledWith(1, "composio");
  expect(meter).toHaveBeenNthCalledWith(2, "composio");
  expect(result.providerPostId).toBe("media-7");
});

it("unwraps data before the result reads the output", async () => {
  request.mockResolvedValueOnce({ id: "outer", data: { id: "inner" } });
  const post = { ...reel, platform: "facebook" as const, kind: "post" as const, media: [] };

  const result = await new ComposioAdapter().publish(post);

  expect(result.providerPostId).toBe("inner");
});

it("does not claim LinkedIn document support without a verified post tool", () => {
  const adapter = new ComposioAdapter();
  expect(adapter.supports("linkedin", "post")).toBe(true);
  expect(adapter.supports("linkedin", "document")).toBe(false);
  expect(adapter.supports("linkedin", "carousel")).toBe(false);
});

it("rejects a platform and kind with no mapping", async () => {
  const adapter = new ComposioAdapter();
  expect(adapter.provider).toBe("composio");
  expect(adapter.supports("instagram", "reel")).toBe(true);
  expect(adapter.supports("youtube", "video")).toBe(false);

  await expect(adapter.publish({ ...reel, platform: "youtube", kind: "video" }))
    .rejects.toThrow("No Composio mapping for youtube video.");
  expect(request).not.toHaveBeenCalled();
  expect(meter).not.toHaveBeenCalled();
});
