"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { validateNewPassword } from "@/lib/auth-validation";
import { RECOVERY_GRANT_COOKIE, consumeRecoveryGrant } from "@/lib/recovery-grant";
import { getRecoveryAccess } from "./access";

export type ResetPasswordState = { ok: false; message: string };

const EXPIRED_MESSAGE = "This password-reset link has expired or was already used. Request a new one.";

export async function updatePassword(_: ResetPasswordState, formData: FormData): Promise<ResetPasswordState> {
  const access = await getRecoveryAccess();
  if (!access) redirect("/forgot-password?error=recovery-required");

  const password = String(formData.get("password") ?? "");
  const confirmation = String(formData.get("confirmation") ?? "");
  const validated = validateNewPassword(password, confirmation);
  if (!validated.ok) return { ok: false, message: validated.message };

  let claimed = false;
  try {
    claimed = await consumeRecoveryGrant(access.user.id, access.grantToken);
  } catch {
    console.error("Password reset grant consumption failed.");
  }
  if (!claimed) return { ok: false, message: EXPIRED_MESSAGE };

  const { error } = await access.supabase.auth.updateUser({ password: validated.password });
  if (error) {
    console.error("Password reset update failed.");
    return { ok: false, message: "Could not update your password. Request a new reset link and try again." };
  }

  const cookieStore = await cookies();
  cookieStore.set({
    name: RECOVERY_GRANT_COOKIE,
    value: "",
    path: "/reset-password",
    maxAge: 0,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
  });

  let globallySignedOut = false;
  try {
    const { error: signOutError } = await access.supabase.auth.signOut({ scope: "global" });
    globallySignedOut = !signOutError;
  } catch {
    globallySignedOut = false;
  }

  if (!globallySignedOut) {
    try {
      await access.supabase.auth.signOut({ scope: "local" });
    } catch {
      // The grant and password are already consumed/updated; never restore either.
    }
    console.error("Password reset global sign-out failed.");
    redirect("/forgot-password?error=signout");
  }

  redirect("/login?reset=success");
}
