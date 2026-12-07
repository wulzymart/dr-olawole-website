import { describe, expect, it } from "vitest";
import { PLATFORM_LABELS, PLATFORM_LIMITS, supports, textLimit } from "./platforms";
import { PLATFORMS } from "./types";

describe("platform rules", () => {
  it("defines limits and a label for every platform", () => {
    for (const platform of PLATFORMS) {
      expect(PLATFORM_LIMITS[platform]).toBeDefined();
      expect(PLATFORM_LABELS[platform]).toBeTruthy();
    }
  });

  it("knows which platforms support stories, reels and shorts", () => {
    expect(supports("instagram", "story")).toBe(true);
    expect(supports("facebook", "story")).toBe(true);
    expect(supports("youtube", "story")).toBe(false);
    expect(supports("youtube", "short")).toBe(true);
    expect(supports("x", "thread")).toBe(true);
    expect(supports("linkedin", "story")).toBe(false);
  });

  it("uses the documented text limits", () => {
    expect(textLimit("x")).toBe(280);
    expect(textLimit("instagram")).toBe(2200);
    expect(textLimit("threads")).toBe(500);
  });
});
