import { expect, it } from "vitest";
import { bestHours, engagementRate, topPosts } from "./analytics-summary";

it("computes engagement rate only with reach", () => {
  expect(engagementRate({ reach: 100, likes: 5, comments: 1, shares: 2, saves: 2 })).toBeCloseTo(0.1);
  expect(engagementRate({ likes: 5 })).toBeNull();
  expect(engagementRate({ reach: 0, likes: 5 })).toBeNull();
});

it("ranks local hours by average engagement", () => {
  const rows = [
    { publishedAt: "2026-12-01T08:00:00Z", metrics: { reach: 100, likes: 9 } },
    { publishedAt: "2026-12-02T08:30:00Z", metrics: { reach: 100, likes: 1 } },
    { publishedAt: "2026-12-01T20:00:00Z", metrics: { reach: 100, likes: 2 } },
  ];
  expect(bestHours(rows, "Africa/Lagos")[0]).toMatchObject({ hour: 9, posts: 2 });
});

it("ranks every hour with the site timezone and caps the list", () => {
  const rows = [
    { publishedAt: "2026-12-01T08:00:00Z", metrics: { likes: 9 } },
    { publishedAt: "2026-12-01T20:00:00Z", metrics: { likes: 2 } },
    { publishedAt: "2026-12-02T08:30:00Z", metrics: { likes: 1 } },
    { publishedAt: "2026-12-03T08:15:00Z", metrics: { likes: 8 } },
  ];
  // 08:00-08:30Z is 09:00-09:30 in Lagos: three posts averaging 6.
  expect(bestHours(rows, "Africa/Lagos", 1)).toEqual([{ hour: 9, score: 6, posts: 3 }]);
  expect(bestHours(rows, "UTC")[0]).toMatchObject({ hour: 8, posts: 3 });
  expect(bestHours(rows, "Africa/Lagos", 0)).toEqual([]);
});

it("ignores unreadable publish times and unknown zones", () => {
  expect(bestHours([{ publishedAt: "not-a-time", metrics: { likes: 5 } }], "Africa/Lagos")).toEqual([]);
  expect(bestHours([{ publishedAt: "2026-12-01T08:00:00Z", metrics: { likes: 5 } }], "Mars/Olympus")).toEqual([]);
});

it("ranks top posts by engagement and keeps their extra fields", () => {
  const rows = [
    { id: "a", metrics: { likes: 2, reach: 500 } },
    { id: "b", metrics: { likes: 5, comments: 1 } },
    { id: "c", metrics: { reach: 900 } },
  ];
  expect(topPosts(rows, 2).map((row) => row.id)).toEqual(["b", "a"]);
  expect(topPosts(rows).map((row) => row.id)).toEqual(["b", "a", "c"]);
  expect(topPosts(rows, 0)).toEqual([]);
  expect(rows.map((row) => row.id)).toEqual(["a", "b", "c"]);
});
