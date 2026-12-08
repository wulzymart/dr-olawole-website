import { expect, it } from "vitest";
import { INSIGHT_MAPPINGS } from "./index";
import { linkedin } from "./linkedin";

it("normalizes X public metrics", () => {
  expect(INSIGHT_MAPPINGS.x.post!.metrics({ data: { public_metrics: { impression_count: 50, like_count: 4, reply_count: 1, retweet_count: 2 } } }))
    .toEqual({ impressions: 50, likes: 4, comments: 1, shares: 2 });
});

it("normalizes LinkedIn share statistics", () => {
  expect(linkedin.post!.metrics({ elements: [{ totalShareStatistics: { impressionCount: 80, likeCount: 3, commentCount: 1 } }] }))
    .toEqual({ impressions: 80, likes: 3, comments: 1 });
});

it("does not register the organization-scoped LinkedIn mapping", () => {
  expect(INSIGHT_MAPPINGS.linkedin).toEqual({});
});

it("normalizes Threads post insights", () => {
  expect(INSIGHT_MAPPINGS.threads.post!.metrics({ views: 30, likes: 2, replies: 1, reposts: 4 }))
    .toEqual({ impressions: 30, likes: 2, comments: 1, shares: 4 });
});

it("normalizes TikTok video statistics", () => {
  expect(INSIGHT_MAPPINGS.tiktok.video!.metrics({ data: { like_count: 5, comment_count: 2, share_count: 1, view_count: 90 } }))
    .toEqual({ likes: 5, comments: 2, shares: 1, impressions: 90 });
});

it("keeps only the metrics a payload provides", () => {
  expect(INSIGHT_MAPPINGS.x.post!.metrics({ data: { public_metrics: { like_count: "7", quote_count: 3 } } }))
    .toEqual({ likes: 7 });
  expect(INSIGHT_MAPPINGS.threads.post!.metrics(null)).toEqual({});
});
