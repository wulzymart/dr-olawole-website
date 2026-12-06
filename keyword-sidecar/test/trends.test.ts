import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = 8003;
const TOKEN = "test-token";
const base = `http://127.0.0.1:${PORT}`;

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(dir, "..");
const entry = path.join(root, "dist", "index.js");

let child: ChildProcess | undefined;
let cacheDir = "";

async function waitForHealth(timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  for (;;) {
    try {
      const res = await fetch(`${base}/health`);
      if (res.ok) return;
    } catch {
      // Server not up yet; retry.
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error("sidecar did not become healthy in time");
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

before(async () => {
  execFileSync(path.join(root, "node_modules", ".bin", "tsc"), [], {
    cwd: root,
    stdio: "pipe",
  });
  fs.copyFileSync(
    path.join(root, "src", "catalogue.json"),
    path.join(root, "dist", "catalogue.json"),
  );
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "keyword-trends-test-"));
  process.env.CACHE_DIR = cacheDir;
  const { trendsCacheKey } = await import("../dist/trends.js");
  const { cacheSet } = await import("../dist/cache.js");
  cacheSet(
    trendsCacheKey(["sleep health", "sleep"], "NG", "en"),
    [
      { keyword: "sleep health", interest: 42, rising: ["sleep health tips"] },
      { keyword: "sleep", interest: 80, rising: [] },
    ],
    24 * 60 * 60 * 1000,
  );
  child = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      PORT: String(PORT),
      KEYWORD_SIDECAR_TOKEN: TOKEN,
      CACHE_DIR: cacheDir,
    },
    stdio: "pipe",
  });
  await waitForHealth();
});

after(() => {
  child?.kill();
  if (cacheDir) fs.rmSync(cacheDir, { recursive: true, force: true });
});

test("GET /trends returns interest per keyword", async () => {
  const res = await fetch(
    "http://127.0.0.1:8003/trends?keywords=sleep%20health,sleep&geo=NG&hl=en",
    { headers: { Authorization: "Bearer test-token" } },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.geo, "NG");
  assert.ok(body.interest.length === 2);
  assert.ok(
    body.interest.every(
      (r: any) => r.interest === null || (r.interest >= 0 && r.interest <= 100),
    ),
  );
});

test("GET /trends with an unknown geo returns 400", async () => {
  const bad = await fetch(
    "http://127.0.0.1:8003/trends?keywords=sleep&geo=XX&hl=en",
    { headers: { Authorization: "Bearer test-token" } },
  );
  assert.equal(bad.status, 400);
});

test("GET /trends with an overlong keyword returns 400", async () => {
  const bad = await fetch(
    `http://127.0.0.1:8003/trends?keywords=${"a".repeat(81)}&geo=NG&hl=en`,
    { headers: { Authorization: "Bearer test-token" } },
  );
  assert.equal(bad.status, 400);
});
