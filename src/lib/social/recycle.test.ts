import { expect, it, vi } from "vitest";
import { postInput } from "./inputs";
import { recycledPostValues, recycleDecision, recycleDue, type RecycleCandidate, type RecycleDeps } from "./recycle";

vi.mock("server-only", () => ({}));

it("recycles a published post after its interval, once", () => {
  const now = "2026-12-10T10:00:00.000Z";
  expect(recycleDecision({ status: "published", recycledFrom: null }, "2026-12-01T10:00:00.000Z", null, 7, now)).toBe(true);
  expect(recycleDecision({ status: "published", recycledFrom: null }, "2026-12-01T10:00:00.000Z", "2026-12-05T10:00:00.000Z", 7, now)).toBe(false);
  expect(recycleDecision({ status: "published", recycledFrom: null }, "2026-12-09T10:00:00.000Z", null, 7, now)).toBe(false);
});

it("never recycles a cancelled or queued post", () => {
  const now = "2026-12-10T10:00:00.000Z";
  expect(recycleDecision({ status: "cancelled", recycledFrom: null }, "2026-12-01T10:00:00.000Z", null, 7, now)).toBe(false);
  expect(recycleDecision({ status: "scheduled", recycledFrom: null }, "2026-12-01T10:00:00.000Z", null, 7, now)).toBe(false);
});

it("recycles a published clone the owner marked evergreen again", () => {
  expect(recycleDecision({ status: "published", recycledFrom: "p0" }, "2026-12-01T10:00:00.000Z", null, 7, "2026-12-10T10:00:00.000Z"))
    .toBe(true);
});

it("is not due when the last clone time cannot be read", () => {
  expect(recycleDecision(
    { status: "published", recycledFrom: null },
    "2026-12-01T10:00:00.000Z",
    "not a date",
    7,
    "2026-12-10T10:00:00.000Z",
  )).toBe(false);
});

it("clones the post without a repeat interval, so evergreen posts do not multiply", () => {
  const values = recycledPostValues({
    id: "p1",
    title: "Sleep",
    body: "Go to bed",
    link_url: "https://example.com/sleep",
    timezone: "Africa/Lagos",
    tags: ["health"],
    source: "dashboard",
  });

  expect(values).toMatchObject({
    status: "draft",
    recycled_from: "p1",
    title: "Sleep",
    body: "Go to bed",
    link_url: "https://example.com/sleep",
    tags: ["health"],
  });
  expect(values.recycle_every_days ?? null).toBeNull();
});

it("needs an interval and a publish before it recycles", () => {
  const now = "2026-12-10T10:00:00.000Z";
  expect(recycleDecision({ status: "published", recycledFrom: null }, "2026-12-01T10:00:00.000Z", null, null, now)).toBe(false);
  expect(recycleDecision({ status: "published", recycledFrom: null }, null, null, 7, now)).toBe(false);
  expect(recycleDecision({ status: "published", recycledFrom: null }, "not a date", null, 7, now)).toBe(false);
});

const NOW = "2026-12-10T10:00:00.000Z";

function candidate(overrides: Partial<RecycleCandidate> = {}): RecycleCandidate {
  return {
    id: "p1",
    status: "published",
    recycledFrom: null,
    everyDays: 7,
    lastPublishedAt: "2026-12-01T10:00:00.000Z",
    lastCloneAt: null,
    ...overrides,
  };
}

function deps(overrides: Partial<RecycleDeps> = {}): RecycleDeps {
  return {
    listCandidates: async () => [candidate()],
    clone: async (id) => `${id}-clone`,
    now: () => NOW,
    recordFailure: () => {},
    ...overrides,
  };
}

it("clones only the posts whose interval elapsed", async () => {
  const cloned: string[] = [];
  const count = await recycleDue(10, deps({
    listCandidates: async () => [
      candidate({ id: "due" }),
      candidate({ id: "fresh", lastPublishedAt: "2026-12-09T10:00:00.000Z" }),
      candidate({ id: "cloned", lastCloneAt: "2026-12-05T10:00:00.000Z" }),
      candidate({ id: "off", everyDays: null }),
    ],
    clone: async (id) => {
      cloned.push(id);
      return `${id}-clone`;
    },
  }));

  expect(count).toBe(1);
  expect(cloned).toEqual(["due"]);
});

it("clones at most the limit per pass", async () => {
  const cloned: string[] = [];
  const count = await recycleDue(2, deps({
    listCandidates: async () => [candidate({ id: "a" }), candidate({ id: "b" }), candidate({ id: "c" })],
    clone: async (id) => {
      cloned.push(id);
      return `${id}-clone`;
    },
  }));

  expect(count).toBe(2);
  expect(cloned).toEqual(["a", "b"]);
});

it("counts only a clone that was actually created", async () => {
  const count = await recycleDue(5, deps({ clone: async () => null }));
  expect(count).toBe(0);
});

it("keeps going when one post fails to clone", async () => {
  const failures: string[] = [];
  const cloned: string[] = [];
  const count = await recycleDue(10, deps({
    listCandidates: async () => [candidate({ id: "bad" }), candidate({ id: "good" })],
    clone: async (id) => {
      if (id === "bad") throw new Error("db down");
      cloned.push(id);
      return `${id}-clone`;
    },
    recordFailure: (id) => failures.push(id),
  }));

  expect(count).toBe(1);
  expect(cloned).toEqual(["good"]);
  expect(failures).toEqual(["bad"]);
});

it("validates the repeat interval on the post input", () => {
  const base = { body: "Hello", targets: [{ platform: "x" as const, kind: "post" as const }] };
  expect(postInput.parse({ ...base, recycleEveryDays: 7 }).recycleEveryDays).toBe(7);
  expect(postInput.parse(base).recycleEveryDays).toBeUndefined();
  expect(() => postInput.parse({ ...base, recycleEveryDays: 0 })).toThrow();
  expect(() => postInput.parse({ ...base, recycleEveryDays: 366 })).toThrow();
  expect(() => postInput.parse({ ...base, recycleEveryDays: 2.5 })).toThrow();
});
