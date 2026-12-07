import { expect, it } from "vitest";
import { classifyFailure, postStatus, retryDecision } from "./publish-state";

it("never retries auth or validation failures", () => {
  expect(retryDecision({ status: 401, message: "expired" }, 1, new Date("2026-12-07T10:00:00Z")))
    .toEqual({ action: "fail", accountExpired: true });
  expect(retryDecision({ status: 422, message: "bad media" }, 1, new Date("2026-12-07T10:00:00Z")))
    .toEqual({ action: "fail" });
});

it("backs off rate limits and gives up after five attempts", () => {
  const now = new Date("2026-12-07T10:00:00Z");
  expect(retryDecision({ status: 429, message: "slow down" }, 1, now))
    .toEqual({ action: "retry", at: "2026-12-07T10:01:00.000Z" });
  expect(retryDecision({ status: 429, message: "slow down" }, 2, now))
    .toEqual({ action: "retry", at: "2026-12-07T10:05:00.000Z" });
  expect(retryDecision({ status: 429, message: "slow down" }, 5, now)).toEqual({ action: "fail" });
});

it("classifies errors", () => {
  expect(classifyFailure({ status: 401 })).toBe("auth");
  expect(classifyFailure({ status: 429 })).toBe("rate_limit");
  expect(classifyFailure({ status: 500 })).toBe("server");
  expect(classifyFailure(new TypeError("fetch failed"))).toBe("network");
  expect(classifyFailure({ status: 400 })).toBe("validation");
});

it("derives the master status", () => {
  expect(postStatus([])).toBe("draft");
  expect(postStatus([{ status: "published" }, { status: "published" }])).toBe("published");
  expect(postStatus([{ status: "published" }, { status: "failed" }])).toBe("partially_published");
  expect(postStatus([{ status: "failed" }])).toBe("failed");
  expect(postStatus([{ status: "published" }, { status: "scheduled" }])).toBe("scheduled");
  expect(postStatus([{ status: "published" }, { status: "publishing" }])).toBe("publishing");
});
