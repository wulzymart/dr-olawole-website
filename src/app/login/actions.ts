"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { endSession } from "@/lib/auth";
import { getBootstrapAdmin } from "@/lib/auth-bootstrap";
import { isValidEmail, normaliseEmail } from "@/lib/auth-validation";
import { claimAdminSignIn } from "@/lib/auth-attempt-limit";
import { signInAdminWithPassword } from "@/lib/better-auth";

export type LoginState = { ok: false; message: string };

export async function signIn(_: LoginState, formData: FormData): Promise<LoginState> {
  const email = normaliseEmail(String(formData.get("email") ?? ""));
  const password = String(formData.get("password") ?? "");
  if (!isValidEmail(email)) return { ok: false, message: "Enter a valid email address." };
  if (!password) return { ok: false, message: "Enter your password." };
  const invalid = { ok: false as const, message: "Email or password is incorrect." };
  const admin = await getBootstrapAdmin();
  if (!admin) return { ok: false, message: "Sign-in is temporarily unavailable. Please try again shortly." };
  if (email !== normaliseEmail(admin.email)) return invalid;
  const requestHeaders = await headers();
  if (!await claimAdminSignIn(requestHeaders)) return invalid;
  try {
    await signInAdminWithPassword(admin.userId, email, password, requestHeaders);
  } catch {
    return invalid;
  }
  const next = String(formData.get("next") ?? "");
  redirect(next.startsWith("/dashboard") && !next.startsWith("//") ? next : "/dashboard");
}

export async function signOut() {
  await endSession();
  redirect("/login");
}
