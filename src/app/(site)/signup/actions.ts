"use server";

import { redirect } from "next/navigation";
import { ensureDefaultAdmin } from "@/lib/auth-bootstrap";
import { isValidEmail, normaliseEmail } from "@/lib/auth-validation";
import { ensurePatientProfile, linkGuestBookingsToUser, safeNextPath, validatePatientSignup } from "@/lib/patient-auth";
import { createClient } from "@/lib/supabase/server";
import { siteUrl } from "@/lib/utils";

export type PatientAuthState = { ok: boolean; message: string };

function nextFrom(formData: FormData): string {
  return safeNextPath(String(formData.get("next") ?? ""), "/account");
}

/**
 * Registers a patient with email + password and sends the confirmation
 * link. Does not sign the patient in: guest bookings are claimed only
 * after the email is verified (see `linkGuestBookingsToUser`), so an
 * unverified session must never exist. Safe against admin-email reuse:
 * administrators sign in at /login, never here.
 */
export async function signUpPatient(_: PatientAuthState, formData: FormData): Promise<PatientAuthState> {
  const next = nextFrom(formData);
  const name = String(formData.get("name") ?? "").trim().slice(0, 120);
  const checked = validatePatientSignup(String(formData.get("email") ?? ""), String(formData.get("password") ?? ""));
  if (!checked.ok) return { ok: false, message: checked.message };

  const bootstrap = await ensureDefaultAdmin();
  if (!bootstrap.ok) return { ok: false, message: "Sign-up is temporarily unavailable. Please try again shortly." };
  if (checked.email === normaliseEmail(bootstrap.email)) {
    return { ok: false, message: "That email is already registered. Please sign in instead." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email: checked.email,
    password: checked.password,
    options: {
      data: { full_name: name || undefined },
      emailRedirectTo: `${siteUrl()}/account?next=${encodeURIComponent(next)}`,
    },
  });
  if (error || !data.user) {
    if (error?.message.toLowerCase().includes("already")) {
      return { ok: false, message: "That email is already registered. Please sign in instead." };
    }
    return { ok: false, message: "We could not create your account. Please try again." };
  }

  await ensurePatientProfile(data.user, name || undefined);
  return {
    ok: true,
    message: `We sent a confirmation link to ${checked.email}. Click it to verify your address, then sign in below.`,
  };
}

/**
 * Signs a patient in and lands them back where they came from. Admin
 * accounts are redirected away: administrators must use /login so a
 * patient session can never reach the dashboard.
 */
export async function signInPatient(_: PatientAuthState, formData: FormData): Promise<PatientAuthState> {
  const next = nextFrom(formData);
  const email = normaliseEmail(String(formData.get("email") ?? ""));
  const password = String(formData.get("password") ?? "");

  if (!isValidEmail(email)) return { ok: false, message: "Enter a valid email address." };
  if (!password) return { ok: false, message: "Enter your password." };

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    if (error?.message.toLowerCase().includes("confirm")) {
      return { ok: false, message: "Please confirm your email first — check your inbox for the link." };
    }
    return { ok: false, message: "Email or password is incorrect." };
  }

  const { data: isAdmin } = await supabase.rpc("is_admin");
  if (isAdmin) {
    await supabase.auth.signOut();
    redirect("/login");
  }

  await ensurePatientProfile(data.user);
  if (data.user.email && data.user.email_confirmed_at) {
    await linkGuestBookingsToUser({ email: data.user.email, userId: data.user.id });
  }
  redirect(next);
}
