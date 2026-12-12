import "server-only";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { authAttemptLimits as limits } from "./db/schema";
import { normaliseEmail } from "./auth-validation";

type Counter = readonly [key: string, maximum: number];
const exhausted = new Error("Authentication request limit reached.");

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function trustedSource(requestHeaders: Headers) {
  const name = process.env.AUTH_TRUSTED_IP_HEADER?.trim();
  if (!name || !/^[a-z0-9-]+$/i.test(name)) return null;
  const ip = requestHeaders.get(name)?.trim();
  if (!ip || ip.includes("%")) return null;
  const family = isIP(ip);
  if (family === 4) return digest(ip);
  if (family === 6) return digest(new URL(`http://[${ip}]`).hostname);
  return null;
}

export function claimAdminSignIn(requestHeaders: Headers) {
  const source = trustedSource(requestHeaders) ?? "unknown";
  return claimCounters(10, [[`admin-login:source:${source}`, 5]]);
}

export function claimPatientAuth(action: "login" | "signup", email: string, requestHeaders: Headers) {
  const signup = action === "signup";
  const counters: Counter[] = [[`${action}:${digest(normaliseEmail(email))}`, signup ? 3 : 5]];
  const source = trustedSource(requestHeaders);
  if (source) counters.push([`${action}:source:${source}`, signup ? 10 : 30]);
  return claimCounters(signup ? 60 : 10, counters);
}

export function claimVerificationEmail(email: string) {
  return claimCounters(1, [[`verification:${digest(normaliseEmail(email))}`, 1], ["verification:site", 20]]);
}

/**
 * Public booking creation. Generous for real patients, bounded per source so a
 * script cannot block the calendar slot by slot. Without a trusted IP header
 * every request shares one bucket, so that fallback is wider.
 */
export function claimBooking(requestHeaders: Headers) {
  const source = trustedSource(requestHeaders);
  return claimCounters(10, [[`booking:source:${source ?? "unknown"}`, source ? 20 : 60]]);
}

/** Public newsletter sign-up. One confirmation mail per address per window,
 * bounded per source so a script cannot mail-bomb a stranger. */
export function claimNewsletter(requestHeaders: Headers) {
  const source = trustedSource(requestHeaders);
  return claimCounters(10, [[`newsletter:source:${source ?? "unknown"}`, source ? 5 : 20]]);
}

/** Public speaking enquiry. Each accepted request sends one email, so the
 * per-source allowance stays small. */
export function claimSpeakingEnquiry(requestHeaders: Headers) {
  const source = trustedSource(requestHeaders);
  return claimCounters(60, [[`speaking:source:${source ?? "unknown"}`, source ? 3 : 10]]);
}

async function claimCounters(minutes: number, counters: Counter[]) {
  try {
    const db = getDb();
    // Keep storage bounded, without waiting behind counters used by other requests.
    await db.execute(sql`DELETE FROM ${limits} WHERE key IN (
      SELECT key FROM ${limits} WHERE expires_at < now() - interval '1 day'
      ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    )`);
    await db.transaction(async (tx) => {
      for (const [key, maximum] of counters) {
        const expiry = sql`now() + ${minutes} * interval '1 minute'`;
        const reset = sql`${limits.expires_at} <= now()`;
        const claimed = await tx.insert(limits).values({ key, attempts: 1, expires_at: expiry })
          .onConflictDoUpdate({
            target: limits.key,
            set: {
              attempts: sql`CASE WHEN ${reset} THEN 1 ELSE ${limits.attempts} + 1 END`,
              expires_at: sql`CASE WHEN ${reset} THEN ${expiry} ELSE ${limits.expires_at} END`,
            },
            setWhere: sql`${reset} OR ${limits.attempts} < ${maximum}`,
          }).returning({ key: limits.key });
        if (!claimed.length) throw exhausted;
      }
    });
    return true;
  } catch (error) {
    if (error !== exhausted) console.error("Authentication request limit unavailable.");
    return false;
  }
}
