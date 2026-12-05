"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { endSession } from "@/lib/auth";
import { getBootstrapAdmin } from "@/lib/auth-bootstrap";
import { isValidEmail, normaliseEmail } from "@/lib/auth-validation";
import { claimAuthAttempt } from "@/lib/auth-attempt-limit";
import { signInAdminWithPassword } from "@/lib/better-auth";

export type LoginState = { ok: false; message: string };

export async function signIn(_: LoginState, formData: FormData): Promise<LoginState> {
  const email = normaliseEmail(String(formData.get("email") ?? ""));
  const password = String(formData.get("password") ?? "");
  if (!isValidEmail(email)) return { ok: false, message: "Enter a valid email address." };
  if (!password) return { ok: false, message: "Enter your password." };
  const invalid = { ok: false as const, message: "Email or password is incorrect." };
  if (!await claimAuthAttempt("login", email)) return { ok: false, message: "Too many sign-in attempts. Please try again later." };
  const admin = await getBootstrapAdmin();
  if (!admin) return { ok: false, message: "Sign-in is temporarily unavailable. Please try again shortly." };
  if (email !== normaliseEmail(admin.email)) return invalid;
  try {
    await signInAdminWithPassword(admin.userId, email, password, await headers());
  } catch {
    return invalid;
  }
  redirect("/dashboard");
}

export async function signOut() {
  await endSession();
  redirect("/login");
}
