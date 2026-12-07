import { expect, it } from "vitest";
import { MAPPINGS } from "./index";
import { COMPOSIO_TOOLS } from "../tools";

const reel = {
  targetId: "t1", platform: "instagram" as const, kind: "reel" as const, text: "Hello", options: {},
  media: [{ id: "m1", url: "https://media.example/video.mp4", type: "video/mp4", alt: "" }],
  account: { provider: "composio" as const, connectedAccountId: "ca-1", externalId: "ig-1" },
};

it("maps an Instagram reel to a container then a publish", () => {
  const mapping = MAPPINGS.instagram.reel!;
  expect(mapping.steps.map((step) => step.tool))
    .toEqual([COMPOSIO_TOOLS.instagram.createContainer, COMPOSIO_TOOLS.instagram.publish]);
  expect(mapping.steps[0].input(reel, [])).toEqual({
    ig_user_id: "ig-1", media_type: "REELS", video_url: "https://media.example/video.mp4", caption: "Hello",
  });
  expect(mapping.steps[1].input(reel, [{ id: "container-9" }])).toEqual({ ig_user_id: "ig-1", creation_id: "container-9" });
  expect(mapping.result([{ id: "container-9" }, { id: "media-7" }]))
    .toEqual({ providerPostId: "media-7", publishedAt: expect.any(String) });
});

it("maps a Facebook page post to one tool", () => {
  const post = { ...reel, platform: "facebook" as const, kind: "post" as const, media: [] };
  const mapping = MAPPINGS.facebook.post!;
  expect(mapping.steps.map((step) => step.tool)).toEqual([COMPOSIO_TOOLS.facebook.createPost]);
  expect(mapping.steps[0].input(post, [])).toEqual({ page_id: "ig-1", message: "Hello" });
  expect(mapping.result([{ id: "123_456" }])).toEqual({ providerPostId: "123_456", publishedAt: expect.any(String) });
});
