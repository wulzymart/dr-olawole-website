"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { endSession } from "@/lib/auth";
import { getBootstrapAdmin } from "@/lib/auth-bootstrap";
import { isValidEmail, normaliseEmail } from "@/lib/auth-validation";
import { getAuth } from "@/lib/better-auth";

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
  try {
    await getAuth().api.signInEmail({ headers: await headers(), body: { email, password } });
  } catch {
    return invalid;
  }
  redirect("/dashboard");
}

export async function signOut() {
  await endSession();
  redirect("/login");
}
