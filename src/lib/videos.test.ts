import { describe, expect, it } from "vitest";
import { embedFor, videoJsonLd, youtubeId } from "./videos";
import type { Video } from "./types";

describe("youtubeId", () => {
  it("reads watch, shorts and short links", () => {
    expect(youtubeId("https://www.youtube.com/watch?v=abc123")).toBe("abc123");
    expect(youtubeId("https://youtube.com/shorts/xyz789")).toBe("xyz789");
    expect(youtubeId("https://youtu.be/q1w2e3")).toBe("q1w2e3");
  });
  it("returns null for other hosts and malformed input", () => {
    expect(youtubeId("https://example.com/watch?v=abc123")).toBeNull();
    expect(youtubeId("not a url")).toBeNull();
  });
});

describe("embedFor", () => {
  it("embeds only youtube", () => {
    expect(embedFor("youtube", "https://youtu.be/q1w2e3")).toEqual({
      kind: "iframe",
      src: "https://www.youtube-nocookie.com/embed/q1w2e3",
    });
    expect(embedFor("instagram", "https://www.instagram.com/reel/abc")).toEqual({ kind: "link" });
  });
  it("links out when a youtube url is saved under another platform", () => {
    expect(embedFor("tiktok", "https://youtu.be/q1w2e3")).toEqual({ kind: "link" });
  });
});

describe("videoJsonLd", () => {
  it("skips videos without a thumbnail or date", () => {
    const base = { title: "A", description: "d", url: "https://youtu.be/a", platform: "youtube", pillar: null, is_featured: true, is_active: true, sort_order: 0, id: "1" } as Video;
    const json = videoJsonLd([
      { ...base, thumbnail_url: "https://x/y.jpg", published_at: "2026-12-01T00:00:00.000Z" },
      { ...base, id: "2", thumbnail_url: null, published_at: null },
    ]) as { mainEntity: unknown[] };
    expect(json.mainEntity).toHaveLength(1);
  });
});
