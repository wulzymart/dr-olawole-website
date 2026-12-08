import { expect, it } from "vitest";
import { INSIGHT_MAPPINGS } from "./index"; // re-exported from meta/youtube

it("normalizes Instagram media insights", () => {
  const mapping = INSIGHT_MAPPINGS.instagram.reel!;
  expect(mapping.input({ providerPostId: "m1", publishedAt: "2026-12-01T10:00:00Z" })).toEqual({ ig_media_id: "m1", metric: "reach,likes,comments,shares,saved,views" });
  expect(mapping.metrics({ data: [
    { name: "reach", values: [{ value: 120 }] },
    { name: "likes", values: [{ value: 9 }] },
    { name: "saved", values: [{ value: 2 }] },
  ] })).toEqual({ reach: 120, likes: 9, saves: 2 });
});

it("normalizes YouTube video statistics", () => {
  const mapping = INSIGHT_MAPPINGS.youtube.video!;
  expect(mapping.metrics({ statistics: { viewCount: "100", likeCount: "7", commentCount: "2" } }))
    .toEqual({ impressions: 100, likes: 7, comments: 2 });
});
