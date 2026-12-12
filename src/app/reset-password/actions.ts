"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getBootstrapAdmin } from "@/lib/auth-bootstrap";
import { validateNewPassword } from "@/lib/auth-validation";
import { RECOVERY_GRANT_COOKIE, resetPasswordWithGrant } from "@/lib/recovery-grant";
import { getRecoveryAccess } from "./access";

export type ResetPasswordState = { ok: false; message: string };

export async function updatePassword(_: ResetPasswordState, formData: FormData): Promise<ResetPasswordState> {
  const token = await getRecoveryAccess();
  if (!token) redirect("/forgot-password?error=recovery-required");
  const validated = validateNewPassword(String(formData.get("password") ?? ""), String(formData.get("confirmation") ?? ""));
  if (!validated.ok) return { ok: false, message: validated.message };
  let result: { userId: string } | null;
  try {
    result = await resetPasswordWithGrant(token, validated.password);
  } catch {
    return { ok: false, message: "Could not update your password. Request a new reset link and try again." };
  }
  if (!result) {
    return { ok: false, message: "This password-reset link has expired or was already used. Request a new one." };
  }
  (await cookies()).set(RECOVERY_GRANT_COOKIE, "", { path: "/reset-password", maxAge: 0 });
  const admin = await getBootstrapAdmin();
  redirect(admin?.userId === result.userId ? "/login?reset=success" : "/signup?reset=success");
}
