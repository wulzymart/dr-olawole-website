import "server-only";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import { randomToken } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { socialOauthStates } from "@/lib/db/schema";
import type { Platform } from "../types";

/** Long enough for a consent screen, short enough that a stolen state goes stale. */
const STATE_TTL_MS = 10 * 60 * 1000;

/**
 * Creates a single-use state row and prunes expired ones first, following
 * the Google OAuth pattern. The optional PKCE verifier is kept server-side
 * so the callback can prove it started the flow.
 */
export async function newState(platform: Platform, adminUserId: string, codeVerifier?: string): Promise<string> {
  const db = getDb();
  const state = randomToken(24);
  try {
    await db.delete(socialOauthStates).where(lte(socialOauthStates.expires_at, sql`now()`));
    await db.insert(socialOauthStates).values({
      state,
      platform,
      admin_user_id: adminUserId,
      code_verifier: codeVerifier ?? null,
      expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString(),
    });
  } catch {
    throw new Error("Could not start sign-in. Try again.");
  }
  return state;
}

/**
 * Consumes the state delete-on-read, so a replayed callback finds nothing.
 * The row must match the platform and the admin who started the flow.
 */
export async function consumeState(
  state: string,
  platform: Platform,
  adminUserId: string,
): Promise<{ codeVerifier: string | null } | null> {
  const [consumed] = await getDb().delete(socialOauthStates)
    .where(and(
      eq(socialOauthStates.state, state),
      eq(socialOauthStates.platform, platform),
      eq(socialOauthStates.admin_user_id, adminUserId),
      gt(socialOauthStates.expires_at, sql`now()`),
    ))
    .returning({ codeVerifier: socialOauthStates.code_verifier });
  return consumed ? { codeVerifier: consumed.codeVerifier } : null;
}
