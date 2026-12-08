import { expect, it, vi } from "vitest";
import { hashtagSetInput, normalizeHashtags } from "./library";

vi.mock("server-only", () => ({}));

it("normalizes hashtags", () => {
  expect(normalizeHashtags(["#sleep", "sleep", " #BP ", "", "x".repeat(80)]))
    .toEqual(["#sleep", "#BP"]);
  expect(normalizeHashtags(["sleep hygiene", "#blood pressure", "  "]))
    .toEqual(["#sleephygiene", "#bloodpressure"]);
  expect(normalizeHashtags(Array.from({ length: 40 }, (_, i) => `tag${i}`))).toHaveLength(30);
});

it("validates a hashtag set", () => {
  expect(hashtagSetInput.safeParse({ name: "", tags: [] }).success).toBe(false);
  expect(hashtagSetInput.safeParse({ name: "Health", tags: ["sleep"] }).success).toBe(true);
});
