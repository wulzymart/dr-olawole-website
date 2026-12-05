import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { getBootstrapAdmin } from "./auth-bootstrap";
import { getDb } from "./db";
import { account, passwordResetGrants as grants, session } from "./db/schema";

export const RECOVERY_GRANT_COOKIE = "dr_recovery_grant";
export const RECOVERY_GRANT_TTL_SECONDS = 900;

function digest(purpose: "link" | "form", token: string) {
  return createHash("sha256").update(`${purpose}:${token}`).digest("hex");
}

const expiresAt = () => new Date(Date.now() + RECOVERY_GRANT_TTL_SECONDS * 1000).toISOString();

function active(userId: string, hash: string) {
  return and(eq(grants.user_id, userId), eq(grants.token_hash, hash), isNull(grants.used_at), gt(grants.expires_at, sql`clock_timestamp()`));
}

/** Replace all previous email and form grants. Only the digest is persisted. */
export async function issueRecoveryLink(userId: string) {
  const token = randomBytes(32).toString("base64url");
  await getDb().transaction(async (tx) => {
    if ((await getBootstrapAdmin(tx))?.userId !== userId) throw new Error("Administrator recovery unavailable.");
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 0))`);
    await tx.update(grants).set({ used_at: sql`now()` }).where(and(eq(grants.user_id, userId), isNull(grants.used_at)));
    await tx.insert(grants).values({ user_id: userId, token_hash: digest("link", token), expires_at: expiresAt() });
  });
  return token;
}

/** An email link can become a form cookie once, without issuing a dashboard session. */
export async function exchangeRecoveryLink(token: string) {
  const admin = await getBootstrapAdmin();
  if (!admin) return null;
  const formToken = randomBytes(32).toString("base64url");
  const updated = await getDb().update(grants).set({ token_hash: digest("form", formToken), expires_at: expiresAt() })
    .where(active(admin.userId, digest("link", token))).returning({ id: grants.id });
  return updated.length ? formToken : null;
}

export async function verifyRecoveryGrant(token: string) {
  const admin = await getBootstrapAdmin();
  if (!admin) return false;
  const rows = await getDb().select({ id: grants.id }).from(grants).where(active(admin.userId, digest("form", token))).limit(1);
  return rows.length === 1;
}

/** The grant, credential and all sessions change together, including on retries. */
export async function resetAdminPassword(token: string, password: string) {
  const passwordHash = await hashPassword(password);
  return getDb().transaction(async (tx) => {
    const admin = await getBootstrapAdmin(tx);
    if (!admin) return false;
    const claimed = await tx.update(grants).set({ used_at: sql`clock_timestamp()` })
      .where(active(admin.userId, digest("form", token))).returning({ id: grants.id });
    if (!claimed.length) return false;
    const updated = await tx.update(account).set({ password: passwordHash, updatedAt: new Date() })
      .where(and(eq(account.userId, admin.userId), eq(account.providerId, "credential"))).returning({ id: account.id });
    if (updated.length !== 1) throw new Error("Administrator credential unavailable.");
    await tx.delete(session).where(eq(session.userId, admin.userId));
    return true;
  });
}
