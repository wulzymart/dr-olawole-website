import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = 8001;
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
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "keyword-sidecar-test-"));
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

test("GET /health returns { ok: true } without auth", async () => {
  const health = await fetch(`${base}/health`).then((r) => r.json());
  assert.equal(health.ok, true);
});

test("GET /catalogue without token returns 401", async () => {
  const unauthed = await fetch(`${base}/catalogue`);
  assert.equal(unauthed.status, 401);
});

test("GET /catalogue with token returns the country catalogue", async () => {
  const res = await fetch(`${base}/catalogue`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.countries));
  const codes = body.countries.map((c: { code: string }) => c.code);
  for (const code of ["NG", "GB", "US", "GH", "CA"]) {
    assert.ok(codes.includes(code), `catalogue missing ${code}`);
  }
});
