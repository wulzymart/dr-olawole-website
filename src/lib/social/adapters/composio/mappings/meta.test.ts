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
  const steps = mapping.steps(reel);
  expect(steps.map((step) => step.tool))
    .toEqual([COMPOSIO_TOOLS.instagram.createContainer, COMPOSIO_TOOLS.instagram.publish]);
  expect(steps[0].input(reel, [])).toEqual({
    ig_user_id: "ig-1", media_type: "REELS", video_url: "https://media.example/video.mp4", caption: "Hello",
  });
  expect(steps[1].input(reel, [{ id: "container-9" }])).toEqual({ ig_user_id: "ig-1", creation_id: "container-9" });
  expect(mapping.result([{ id: "container-9" }, { id: "media-7" }]))
    .toEqual({ providerPostId: "media-7", publishedAt: expect.any(String) });
});

it("maps an Instagram carousel to child containers, a parent, then a publish", () => {
  const carousel = {
    ...reel,
    kind: "carousel" as const,
    media: [
      { id: "m1", url: "https://media.example/a.jpg", type: "image/jpeg", alt: "" },
      { id: "m2", url: "https://media.example/b.jpg", type: "image/jpeg", alt: "" },
    ],
  };
  const mapping = MAPPINGS.instagram.carousel!;
  const steps = mapping.steps(carousel);
  expect(steps).toHaveLength(carousel.media.length + 2);
  expect(steps.map((step) => step.tool)).toEqual([
    COMPOSIO_TOOLS.instagram.createContainer,
    COMPOSIO_TOOLS.instagram.createContainer,
    COMPOSIO_TOOLS.instagram.createContainer,
    COMPOSIO_TOOLS.instagram.publish,
  ]);
  const children = [{ id: "child-1" }, { id: "child-2" }];
  expect(steps[0].input(carousel, [])).toEqual({
    ig_user_id: "ig-1", is_carousel_item: true, image_url: "https://media.example/a.jpg",
  });
  expect(steps[1].input(carousel, [children[0]])).toEqual({
    ig_user_id: "ig-1", is_carousel_item: true, image_url: "https://media.example/b.jpg",
  });
  expect(steps[2].input(carousel, children)).toEqual({
    ig_user_id: "ig-1", media_type: "CAROUSEL", children: ["child-1", "child-2"], caption: "Hello",
  });
  expect(steps[3].input(carousel, [...children, { id: "parent-3" }])).toEqual({
    ig_user_id: "ig-1", creation_id: "parent-3",
  });
});

it("maps a Facebook page post to one tool", () => {
  const post = { ...reel, platform: "facebook" as const, kind: "post" as const, media: [] };
  const mapping = MAPPINGS.facebook.post!;
  const steps = mapping.steps(post);
  expect(steps.map((step) => step.tool)).toEqual([COMPOSIO_TOOLS.facebook.createPost]);
  expect(steps[0].input(post, [])).toEqual({ page_id: "ig-1", message: "Hello" });
  expect(mapping.result([{ id: "123_456" }])).toEqual({ providerPostId: "123_456", publishedAt: expect.any(String) });
});
