import { expect, it } from "vitest";
import { resolveTargetContent, splitThread, validateTarget } from "./content";

it("falls back to the master text when a target has no override", () => {
  expect(resolveTargetContent("Master", { content: "  " })).toBe("Master");
  expect(resolveTargetContent("Master", { content: " Custom " })).toBe("Custom");
});

it("rejects over-limit text and unsupported kinds", () => {
  expect(validateTarget({ platform: "x", kind: "post", text: "a".repeat(281), media: [] }))
    .toContain("X allows 280 characters; this is 281.");
  expect(validateTarget({ platform: "youtube", kind: "story", text: "hi", media: [] }))
    .toContain("YouTube does not support stories.");
});

it("requires a video for reels and shorts", () => {
  const image = { kind: "image" as const };
  expect(validateTarget({ platform: "instagram", kind: "reel", text: "hi", media: [image] }))
    .toContain("Instagram reels need a video.");
});

it("rejects a text-only Instagram post before it is scheduled", () => {
  const image = { kind: "image" as const };
  expect(validateTarget({ platform: "instagram", kind: "post", text: "hi", media: [] }))
    .toContain("Instagram posts need an image or video.");
  expect(validateTarget({ platform: "instagram", kind: "carousel", text: "hi", media: [] }))
    .toContain("Instagram carousels need an image or video.");
  expect(validateTarget({ platform: "instagram", kind: "post", text: "hi", media: [image] })).toEqual([]);
});

it("requires images for the TikTok photo kinds", () => {
  const video = { kind: "video" as const };
  expect(validateTarget({ platform: "tiktok", kind: "post", text: "hi", media: [video] }))
    .toContain("TikTok posts need an image.");
  expect(validateTarget({ platform: "tiktok", kind: "carousel", text: "hi", media: [{ kind: "image" }] }))
    .toEqual([]);
});

it("requires a video for every YouTube kind", () => {
  expect(validateTarget({ platform: "youtube", kind: "video", text: "hi", media: [{ kind: "image" }] }))
    .toContain("YouTube videos need a video.");
  expect(validateTarget({ platform: "youtube", kind: "short", text: "hi", media: [] }))
    .toContain("YouTube shorts need a video.");
});

it("accepts a valid target", () => {
  expect(validateTarget({
    platform: "instagram", kind: "reel", text: "hi",
    media: [{ kind: "video" }],
  })).toEqual([]);
});

it("splits a thread on paragraph, sentence and word boundaries", () => {
  expect(splitThread("First paragraph.\n\nSecond paragraph that is longer.", 30))
    .toEqual(["First paragraph.", "Second paragraph that is", "longer."]);
});

it("never returns an over-limit thread part", () => {
  for (const part of splitThread("word ".repeat(100), 40)) expect(part.length).toBeLessThanOrEqual(40);
});
