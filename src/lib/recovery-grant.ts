import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { createAdminClient } from "./supabase/admin";

export const RECOVERY_GRANT_COOKIE = "dr_recovery_grant";
export const RECOVERY_GRANT_TTL_SECONDS = 900;

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/** Bind a verified recovery session to one short-lived password-change attempt. */
export async function issueRecoveryGrant(userId: string): Promise<string> {
  const db = createAdminClient();
  const now = new Date();
  const token = randomBytes(32).toString("base64url");

  const { error: invalidateError } = await db
    .from("password_reset_grants")
    .update({ used_at: now.toISOString() })
    .eq("user_id", userId)
    .is("used_at", null);
  if (invalidateError) throw new Error("Could not create a password recovery grant.");

  const { error } = await db.from("password_reset_grants").insert({
    user_id: userId,
    token_hash: hashToken(token),
    expires_at: new Date(now.getTime() + RECOVERY_GRANT_TTL_SECONDS * 1000).toISOString(),
  });
  if (error) throw new Error("Could not create a password recovery grant.");

  return token;
}

export async function verifyRecoveryGrant(userId: string, token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const { data, error } = await createAdminClient()
    .from("password_reset_grants")
    .select("id")
    .eq("token_hash", hashToken(token))
    .eq("user_id", userId)
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  return !error && data !== null;
}

/** Claim the grant atomically so concurrent submissions cannot both succeed. */
export async function consumeRecoveryGrant(userId: string, token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const { data, error } = await createAdminClient()
    .from("password_reset_grants")
    .update({ used_at: new Date().toISOString() })
    .eq("token_hash", hashToken(token))
    .eq("user_id", userId)
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .select("id")
    .maybeSingle();
  return !error && data !== null;
}
