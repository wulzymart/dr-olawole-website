"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { validateNewPassword } from "@/lib/auth-validation";
import { RECOVERY_GRANT_COOKIE, resetAdminPassword } from "@/lib/recovery-grant";
import { getRecoveryAccess } from "./access";

export type ResetPasswordState = { ok: false; message: string };

export async function updatePassword(_: ResetPasswordState, formData: FormData): Promise<ResetPasswordState> {
  const token = await getRecoveryAccess();
  if (!token) redirect("/forgot-password?error=recovery-required");
  const validated = validateNewPassword(String(formData.get("password") ?? ""), String(formData.get("confirmation") ?? ""));
  if (!validated.ok) return { ok: false, message: validated.message };
  try {
    if (!await resetAdminPassword(token, validated.password)) {
      return { ok: false, message: "This password-reset link has expired or was already used. Request a new one." };
    }
  } catch {
    return { ok: false, message: "Could not update your password. Request a new reset link and try again." };
  }

  (await cookies()).set(RECOVERY_GRANT_COOKIE, "", { path: "/reset-password", maxAge: 0 });
  redirect("/login?reset=success");
}
