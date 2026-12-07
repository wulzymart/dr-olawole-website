import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { safeEqual } from "@/lib/crypto";
import { SCOPES, type Scope } from "./scopes";

export const API_KEY_PREFIX = "sms";

/** Shape of a key: `sms_<8 hex prefix>_<secret>`. */
const KEY_PATTERN = /^sms_([a-f0-9]{8})_[A-Za-z0-9_-]+$/;

export type ApiKeyRow = {
  key_hash: string;
  scopes: string[];
  revoked_at: string | null;
};

export type VerifyResult =
  | { ok: true; scopes: Scope[] }
  | { ok: false; reason: "invalid" | "revoked" };

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** Creates a new key. Only the returned hash may be stored; the key is shown once. */
export function generateApiKey(
  random: (n: number) => Buffer = randomBytes,
): { key: string; prefix: string; hash: string } {
  // Exactly 8 hex characters, even if a caller's random source returns more than asked.
  const prefix = random(4).toString("hex").slice(0, 8);
  const secret = random(24).toString("base64url");
  const key = `${API_KEY_PREFIX}_${prefix}_${secret}`;
  return { key, prefix, hash: hashApiKey(key) };
}

export function parseApiKey(key: string): { prefix: string } | null {
  const match = KEY_PATTERN.exec(key);
  return match ? { prefix: match[1] } : null;
}

export async function verifyApiKey(
  raw: string,
  lookup: (prefix: string) => Promise<ApiKeyRow | null>,
): Promise<VerifyResult> {
  const parsed = parseApiKey(raw);
  if (!parsed) return { ok: false, reason: "invalid" };
  const row = await lookup(parsed.prefix);
  if (!row || !safeEqual(row.key_hash, hashApiKey(raw))) return { ok: false, reason: "invalid" };
  if (row.revoked_at) return { ok: false, reason: "revoked" };
  const scopes = row.scopes.filter((scope): scope is Scope => (SCOPES as readonly string[]).includes(scope));
  return { ok: true, scopes };
}
