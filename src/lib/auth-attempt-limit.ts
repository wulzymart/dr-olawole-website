import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { authAttemptLimits as limits } from "./db/schema";
import { normaliseEmail } from "./auth-validation";

const rules = {
  login: { minutes: 10, address: 5, site: 300 },
  signup: { minutes: 60, address: 3, site: 100 },
  verification: { minutes: 1, address: 1, site: 20 },
};
const exhausted = new Error("Authentication request limit reached.");

/** Per-address and site budgets work across replicas, including requests without trusted IP information. */
export async function claimAuthAttempt(action: keyof typeof rules, email: string) {
  try {
    const db = getDb();
    // Keep storage bounded, without waiting behind counters used by other requests.
    await db.execute(sql`DELETE FROM ${limits} WHERE key IN (
      SELECT key FROM ${limits} WHERE expires_at < now() - interval '1 day'
      ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    )`);
    const rule = rules[action];
    const digest = createHash("sha256").update(normaliseEmail(email)).digest("hex");
    await db.transaction(async (tx) => {
      for (const [scope, maximum] of [[digest, rule.address], ["site", rule.site]] as const) {
        const expiry = sql`now() + ${rule.minutes} * interval '1 minute'`;
        const reset = sql`${limits.expires_at} <= now()`;
        const claimed = await tx.insert(limits).values({ key: `${action}:${scope}`, attempts: 1, expires_at: expiry })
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
