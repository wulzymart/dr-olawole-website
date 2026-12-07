import { expect, it } from "vitest";
import { PLATFORM_LIMITS } from "../../../platforms";
import { MAPPINGS } from "./index";
import { COMPOSIO_TOOLS } from "../tools";

const video = {
  targetId: "t1", text: "Description", title: "My title", options: { privacy: "public" },
  media: [{ id: "m1", url: "https://media.example/v.mp4", type: "video/mp4", alt: "" }],
  account: { provider: "composio" as const, connectedAccountId: "ca-1", externalId: "yt-1" },
};
const youtubeVideo = { ...video, platform: "youtube" as const, kind: "video" as const };
const tiktokVideo = { ...video, platform: "tiktok" as const, kind: "video" as const };

it("maps a YouTube video with its metadata", () => {
  const step = MAPPINGS.youtube.video!.steps(youtubeVideo)[0];
  expect(step.input(youtubeVideo, [])).toEqual({
    title: "My title", description: "Description", video_url: "https://media.example/v.mp4",
    privacy_status: "public",
  });
});

it("rejects a YouTube mapping without a video", () => {
  const post = { ...youtubeVideo, media: [] };
  expect(() => MAPPINGS.youtube.video!.steps(post)[0].input(post, [])).toThrow("YouTube needs a video.");
});

it("maps a TikTok video", () => {
  expect(MAPPINGS.tiktok.video!.steps(tiktokVideo)[0].input(tiktokVideo, []))
    .toMatchObject({ video_url: "https://media.example/v.mp4" });
});

it("defaults a YouTube upload to private with a title truncated at the platform limit", () => {
  const post = { ...youtubeVideo, title: undefined, options: {}, text: "d".repeat(150) };
  const input = MAPPINGS.youtube.video!.steps(post)[0].input(post, []);
  expect(input).toEqual({
    title: "d".repeat(PLATFORM_LIMITS.youtube.title), description: "d".repeat(150),
    video_url: "https://media.example/v.mp4", privacy_status: "private",
  });
  expect((input.title as string)).toHaveLength(PLATFORM_LIMITS.youtube.title);
});

it("passes YouTube tags through", () => {
  const post = { ...youtubeVideo, options: { tags: ["one", "two"] } };
  expect(MAPPINGS.youtube.video!.steps(post)[0].input(post, [])).toMatchObject({ tags: ["one", "two"] });
});

it("maps a YouTube short with the same upload tool", () => {
  const post = { ...youtubeVideo, kind: "short" as const };
  expect(MAPPINGS.youtube.short!.steps(post)[0].tool).toBe(COMPOSIO_TOOLS.youtube.uploadVideo);
});

it("defaults a TikTok video to a private draft with interactions enabled", () => {
  const post = { ...tiktokVideo, options: {} };
  expect(MAPPINGS.tiktok.video!.steps(post)[0].input(post, [])).toMatchObject({
    privacy_level: "SELF_ONLY", disable_comment: false, disable_duet: false, disable_stitch: false,
  });
});

it("maps TikTok options into privacy and interaction flags", () => {
  const post = {
    ...tiktokVideo,
    options: { privacy_level: "PUBLIC_TO_EVERYONE", disable_comment: true, disable_duet: true, disable_stitch: true },
  };
  expect(MAPPINGS.tiktok.video!.steps(post)[0].input(post, [])).toMatchObject({
    privacy_level: "PUBLIC_TO_EVERYONE", disable_comment: true, disable_duet: true, disable_stitch: true,
  });
});

it("maps TikTok photo posts and carousels to the photo tool with image URLs", () => {
  const media = [
    { id: "m1", url: "https://media.example/a.jpg", type: "image/jpeg", alt: "" },
    { id: "m2", url: "https://media.example/b.jpg", type: "image/jpeg", alt: "" },
  ];
  for (const kind of ["post", "carousel"] as const) {
    const post = { ...tiktokVideo, kind, media };
    const step = MAPPINGS.tiktok[kind]!.steps(post)[0];
    expect(step.tool).toBe(COMPOSIO_TOOLS.tiktok.uploadPhotos);
    expect(step.input(post, [])).toMatchObject({
      photo_urls: ["https://media.example/a.jpg", "https://media.example/b.jpg"],
    });
  }
});
