import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(dir, "..");

let cacheDir = "";
const realFetch = globalThis.fetch;

function jsonBody(payload: unknown): string {
  return `)]}',\n${JSON.stringify(payload)}`;
}

function ok(body: string): Response {
  return { status: 200, ok: true, text: async () => body } as Response;
}

function rateLimited(): Response {
  return { status: 429, ok: false, text: async () => "<html>Too Many Requests</html>" } as Response;
}

before(async () => {
  execFileSync(path.join(root, "node_modules", ".bin", "tsc"), [], {
    cwd: root,
    stdio: "pipe",
  });
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "keyword-trends-cold-"));
  process.env.CACHE_DIR = cacheDir;
});

after(() => {
  globalThis.fetch = realFetch;
  if (cacheDir) fs.rmSync(cacheDir, { recursive: true, force: true });
});

test("averageInterest averages, rounds, and returns null on empty", async () => {
  const { averageInterest } = await import("../dist/trends.js");
  assert.equal(averageInterest([{ value: [10, 20] }, { value: [30, 40] }], 0), 20);
  assert.equal(averageInterest([{ value: [10, 20] }, { value: [30, 40] }], 1), 30);
  assert.equal(averageInterest([{ value: [1, 1] }, { value: [2, 2] }], 0), 2);
  assert.equal(averageInterest([], 0), null);
  assert.equal(averageInterest([{ novalue: true }], 0), null);
});

test("topRising takes the top 3 rising queries or []", async () => {
  const { topRising } = await import("../dist/trends.js");
  assert.deepEqual(
    topRising([
      { rankedKeyword: [{ query: "top" }] },
      { rankedKeyword: [{ query: "r1" }, { query: "r2" }, { query: "r3" }, { query: "r4" }] },
    ]),
    ["r1", "r2", "r3"],
  );
  assert.deepEqual(topRising([]), []);
  assert.deepEqual(topRising(undefined), []);
});

test("fetchTrends extracts per-keyword interest and positional rising", async () => {
  const { fetchTrends } = await import("../dist/trends.js");
  const explore = jsonBody({
    widgets: [
      { id: "TIMESERIES", title: "Interest over time", token: "tok-multi", request: {} },
      { id: "RELATED_QUERIES", token: "tok-rq0", request: {} },
      { id: "RELATED_QUERIES", token: "tok-rq1", request: {} },
    ],
  });
  const multiline = jsonBody({
    default: { timelineData: [{ time: "t1", value: [10, 20] }, { time: "t2", value: [30, 40] }] },
  });
  const related0 = jsonBody({
    default: {
      rankedList: [
        { rankedKeyword: [{ query: "top0" }] },
        { rankedKeyword: [{ query: "r1" }, { query: "r2" }, { query: "r3" }, { query: "r4" }] },
      ],
    },
  });
  const related1 = jsonBody({
    default: {
      rankedList: [
        { rankedKeyword: [{ query: "top1" }] },
        { rankedKeyword: [{ query: "s1" }] },
      ],
    },
  });
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes("/trends/api/explore")) return ok(explore);
    if (url.includes("multiline")) return ok(multiline);
    if (url.includes("token=tok-rq0")) return ok(related0);
    return ok(related1);
  }) as typeof fetch;
  try {
    const result = await fetchTrends(["alpha", "beta"], "NG", "en");
    assert.equal(result.length, 2);
    assert.equal(result[0]?.keyword, "alpha");
    assert.equal(result[0]?.interest, 20);
    assert.deepEqual(result[0]?.rising, ["r1", "r2", "r3"]);
    assert.equal(result[1]?.keyword, "beta");
    assert.equal(result[1]?.interest, 30);
    assert.deepEqual(result[1]?.rising, ["s1"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("fetchTrends leaves unmatched keywords at [] when widgets are short", async () => {
  const { fetchTrends } = await import("../dist/trends.js");
  const explore = jsonBody({
    widgets: [
      { id: "TIMESERIES", title: "Interest over time", token: "tok-multi", request: {} },
      { id: "RELATED_QUERIES", token: "tok-rq0", request: {} },
    ],
  });
  const multiline = jsonBody({
    default: { timelineData: [{ time: "t1", value: [50, 60] }] },
  });
  const related0 = jsonBody({
    default: {
      rankedList: [
        { rankedKeyword: [{ query: "top0" }] },
        { rankedKeyword: [{ query: "only0" }] },
      ],
    },
  });
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes("/trends/api/explore")) return ok(explore);
    if (url.includes("multiline")) return ok(multiline);
    return ok(related0);
  }) as typeof fetch;
  try {
    const result = await fetchTrends(["alpha", "beta", "gamma"], "NG", "en");
    assert.deepEqual(result[0]?.rising, ["only0"]);
    // Must NOT inherit alpha's queries; [] per spec.
    assert.deepEqual(result[1]?.rising, []);
    assert.deepEqual(result[2]?.rising, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("fetchTrends throws UpstreamBusy on 429 (never empty 200)", async () => {
  const { fetchTrends, UpstreamBusy } = await import("../dist/trends.js");
  globalThis.fetch = (async () => rateLimited()) as typeof fetch;
  try {
    await assert.rejects(() => fetchTrends(["uniqueseed429"], "", "en"), UpstreamBusy);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("fetchTrends throws UpstreamBusy when everything is empty (never empty 200)", async () => {
  const { fetchTrends, UpstreamBusy } = await import("../dist/trends.js");
  const explore = jsonBody({
    widgets: [
      { id: "TIMESERIES", title: "Interest over time", token: "tok-multi", request: {} },
      { id: "RELATED_QUERIES", token: "tok-rq0", request: {} },
    ],
  });
  const empty = jsonBody({ default: {} });
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes("/trends/api/explore")) return ok(explore);
    return ok(empty);
  }) as typeof fetch;
  try {
    await assert.rejects(() => fetchTrends(["uniqueseedempty"], "", "en"), UpstreamBusy);
  } finally {
    globalThis.fetch = realFetch;
  }
});
