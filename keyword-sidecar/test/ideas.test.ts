import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = 8002;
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
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "keyword-ideas-test-"));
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

test("GET /ideas expands a seed into scored suggestions", async () => {
  const res = await fetch(
    "http://127.0.0.1:8002/ideas?seed=sleep%20health&gl=NG&hl=en&limit=10",
    { headers: { Authorization: "Bearer test-token" } },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.ideas.length >= 1 && body.ideas.length <= 10);
});

test("GET /ideas with an empty seed returns 400", async () => {
  const bad = await fetch(
    "http://127.0.0.1:8002/ideas?seed=&gl=NG&hl=en",
    { headers: { Authorization: "Bearer test-token" } },
  );
  assert.equal(bad.status, 400);
});

test("GET /ideas with an overlong seed returns 400", async () => {
  const bad = await fetch(
    `http://127.0.0.1:8002/ideas?seed=${"a".repeat(81)}&gl=NG&hl=en`,
    { headers: { Authorization: "Bearer test-token" } },
  );
  assert.equal(bad.status, 400);
});

test("GET /ideas with a control-character seed returns 400", async () => {
  const bad = await fetch(
    "http://127.0.0.1:8002/ideas?seed=sleep%01health&gl=NG&hl=en",
    { headers: { Authorization: "Bearer test-token" } },
  );
  assert.equal(bad.status, 400);
});
