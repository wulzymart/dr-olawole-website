import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "./db";

export type PasswordResetRequestClaim = "allowed" | "throttled" | "error";

export async function claimPasswordResetRequest(userId: string): Promise<PasswordResetRequestClaim> {
  try {
    const result = await getDb().execute<{ status: string }>(sql`SELECT claim_password_reset_request(${userId}::uuid) AS status`);
    return result.rows[0]?.status === "allowed" ? "allowed" : "throttled";
  } catch {
    return "error";
  }
}
