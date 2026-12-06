import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function cacheDir(): string {
  return process.env.CACHE_DIR ?? "/data";
}

function fileFor(key: string): string {
  const hash = crypto.createHash("sha256").update(key).digest("hex");
  return path.join(cacheDir(), `${hash}.json`);
}

export function cacheGet<T>(key: string): T | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(fileFor(key), "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as { expiresAt: number; value: T };
    if (typeof parsed.expiresAt !== "number" || Date.now() > parsed.expiresAt) {
      try {
        fs.unlinkSync(fileFor(key));
      } catch {
        // Best effort cleanup of the stale entry.
      }
      return undefined;
    }
    return parsed.value;
  } catch {
    return undefined;
  }
}

export function cacheSet(key: string, value: unknown, ttlMs: number): void {
  fs.mkdirSync(cacheDir(), { recursive: true });
  const payload = JSON.stringify({ expiresAt: Date.now() + ttlMs, value });
  fs.writeFileSync(fileFor(key), payload, "utf8");
}
