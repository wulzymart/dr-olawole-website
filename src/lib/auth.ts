import "server-only";
import { redirect } from "next/navigation";
import { createClient } from "./supabase/server";
import { createAdminClient } from "./supabase/admin";

/**
 * Every dashboard page and action calls this. It checks the session with
 * Supabase (not just a cookie) and that the user is in the admins table.
 * The returned client acts as the user, so database RLS applies too.
 */
export async function requireAdmin() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: isAdmin } = await supabase.rpc("is_admin");
  if (!isAdmin) redirect("/login?error=not-admin");
  return { supabase, user };
}

/**
 * Creates the single profile row for a patient account. Rows are written
 * with the service role because there is deliberately no patient insert
 * policy (patients read/update only their own row). One profile per
 * account is enforced by the user_id primary key; a repeat call upserts
 * without clearing saved biodata.
 */
export async function createPatientProfile(args: { userId: string; email: string; fullName?: string | null }) {
  const db = createAdminClient();
  const { error } = await db.from("patient_profiles").upsert(
    {
      user_id: args.userId,
      email: args.email,
      full_name: args.fullName ?? null,
    },
    { onConflict: "user_id", ignoreDuplicates: true },
  );
  if (error) console.error("createPatientProfile", error);
}
