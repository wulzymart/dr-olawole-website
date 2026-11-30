import "server-only";
import { createAdminClient } from "./supabase/admin";

export type PasswordResetRequestClaim = "allowed" | "throttled" | "error";

/**
 * Atomically claim one password-reset request slot for the administrator.
 * The database enforces a short cooldown and a rolling daily cap across
 * server instances; failures are treated as unavailable, never allowed.
 */
export async function claimPasswordResetRequest(userId: string): Promise<PasswordResetRequestClaim> {
  try {
    const { data, error } = await createAdminClient().rpc("claim_password_reset_request", {
      p_user_id: userId,
    });
    if (error) return "error";
    return data === "allowed" ? "allowed" : "throttled";
  } catch {
    return "error";
  }
}
