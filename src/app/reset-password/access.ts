import "server-only";
import { cookies } from "next/headers";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { ensureDefaultAdmin } from "@/lib/auth-bootstrap";
import { RECOVERY_GRANT_COOKIE, verifyRecoveryGrant } from "@/lib/recovery-grant";
import { createClient } from "@/lib/supabase/server";

export type RecoveryAccess = {
  supabase: SupabaseClient;
  user: User;
  grantToken: string;
};

/** Authorize access to the new-password form only for a verified recovery session. */
export async function getRecoveryAccess(): Promise<RecoveryAccess | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const bootstrap = await ensureDefaultAdmin();
  if (!bootstrap.ok || bootstrap.userId !== user.id) return null;

  const { data: isAdmin, error } = await supabase.rpc("is_admin");
  if (error || isAdmin !== true) return null;

  const grantToken = (await cookies()).get(RECOVERY_GRANT_COOKIE)?.value;
  if (!grantToken || !(await verifyRecoveryGrant(user.id, grantToken))) return null;

  return { supabase, user, grantToken };
}
