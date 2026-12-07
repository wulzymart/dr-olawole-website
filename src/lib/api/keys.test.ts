import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { generateApiKey, hashApiKey, parseApiKey, verifyApiKey } from "./keys";

vi.mock("server-only", () => ({}));

it("generates a prefixed key and stores only its hash", () => {
  const { key, prefix, hash } = generateApiKey(() => Buffer.alloc(24, 7));
  expect(key).toMatch(/^sms_[a-f0-9]{8}_[A-Za-z0-9_-]+$/);
  expect(key.startsWith(`sms_${prefix}_`)).toBe(true);
  expect(hash).toBe(createHash("sha256").update(key).digest("hex"));
  expect(hashApiKey(key)).toBe(hash);
});

it("parses only well-formed keys", () => {
  expect(parseApiKey("sms_ab12cd34_secret")).toEqual({ prefix: "ab12cd34" });
  expect(parseApiKey("nope")).toBeNull();
  expect(parseApiKey("sms_ZZZZZZZZ_secret")).toBeNull();
});

it("verifies against the stored hash and revocation", async () => {
  const { key, prefix, hash } = generateApiKey();
  const row = { key_hash: hash, scopes: ["posts:read"], revoked_at: null };
  await expect(verifyApiKey(key, async () => row)).resolves.toEqual({ ok: true, scopes: ["posts:read"] });
  await expect(verifyApiKey(key, async () => ({ ...row, key_hash: "0".repeat(64) })))
    .resolves.toEqual({ ok: false, reason: "invalid" });
  await expect(verifyApiKey(key, async () => ({ ...row, revoked_at: "2026-12-07T00:00:00.000Z" })))
    .resolves.toEqual({ ok: false, reason: "revoked" });
  await expect(verifyApiKey(`${prefix}`, async () => row)).resolves.toEqual({ ok: false, reason: "invalid" });
});
