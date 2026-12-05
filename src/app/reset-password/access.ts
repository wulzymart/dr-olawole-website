import "server-only";
import { cookies } from "next/headers";
import { RECOVERY_GRANT_COOKIE, verifyRecoveryGrant } from "@/lib/recovery-grant";

export async function getRecoveryAccess() {
  const token = (await cookies()).get(RECOVERY_GRANT_COOKIE)?.value;
  return token && await verifyRecoveryGrant(token) ? token : null;
}
