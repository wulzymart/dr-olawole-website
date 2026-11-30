"use server";

import { redirect } from "next/navigation";
import { ensureDefaultAdmin } from "@/lib/auth-bootstrap";
import { isValidEmail, normaliseEmail } from "@/lib/auth-validation";
import { createClient } from "@/lib/supabase/server";

export type LoginState = { ok: false; message: string };

/** Signs the single administrator in with an email and password. */
export async function signIn(_: LoginState, formData: FormData): Promise<LoginState> {
  const email = normaliseEmail(String(formData.get("email") ?? ""));
  const password = String(formData.get("password") ?? "");

  if (!isValidEmail(email)) return { ok: false, message: "Enter a valid email address." };
  if (!password) return { ok: false, message: "Enter your password." };

  const admin = await ensureDefaultAdmin();
  if (!admin.ok) return { ok: false, message: "Sign-in is temporarily unavailable. Please try again shortly." };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return { ok: false, message: "Email or password is incorrect." };

  redirect("/dashboard");
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
