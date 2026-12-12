"use server";

import { APIError } from "better-auth/api";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { claimPatientAuth } from "@/lib/auth-attempt-limit";
import { getBootstrapAdmin } from "@/lib/auth-bootstrap";
import { isValidEmail, normaliseEmail } from "@/lib/auth-validation";
import { getAuth } from "@/lib/better-auth";
import { ensurePatientProfile } from "@/lib/patient-profile";
import { linkGuestBookingsToUser, safeNextPath, validatePatientSignup } from "@/lib/patient-auth";

export type PatientAuthState = { ok: boolean; message: string };

function nextFrom(formData: FormData) {
  return safeNextPath(String(formData.get("next") ?? ""), "/account");
}

export async function signUpPatient(_: PatientAuthState, formData: FormData): Promise<PatientAuthState> {
  const next = nextFrom(formData);
  const name = String(formData.get("name") ?? "").trim().slice(0, 120);
  const checked = validatePatientSignup(String(formData.get("email") ?? ""), String(formData.get("password") ?? ""));
  if (!checked.ok) return { ok: false, message: checked.message };

  const admin = await getBootstrapAdmin();
  if (!admin) return { ok: false, message: "Sign-up is temporarily unavailable. Please try again shortly." };
  if (checked.email === normaliseEmail(admin.email)) return { ok: false, message: "That email is already registered. Please sign in instead." };
  const requestHeaders = await headers();
  if (!await claimPatientAuth("signup", checked.email, requestHeaders)) return { ok: false, message: "Too many sign-up attempts. Please try again later." };
  try {
    await getAuth().api.signUpEmail({ headers: requestHeaders, body: {
      name, email: checked.email, password: checked.password, callbackURL: `/account?verified=1&next=${encodeURIComponent(next)}`,
    } });
  } catch {
    return { ok: false, message: "We could not create your account. Please try again." };
  }
  return { ok: true, message: "Check your inbox for a verification link. If it does not arrive, sign in below and we will send a new one." };
}

export async function signInPatient(_: PatientAuthState, formData: FormData): Promise<PatientAuthState> {
  const next = nextFrom(formData);
  const email = normaliseEmail(String(formData.get("email") ?? ""));
  const password = String(formData.get("password") ?? "");
  if (!isValidEmail(email)) return { ok: false, message: "Enter a valid email address." };
  if (!password) return { ok: false, message: "Enter your password." };

  const admin = await getBootstrapAdmin();
  if (!admin) return { ok: false, message: "Sign-in is temporarily unavailable. Please try again shortly." };
  if (email === normaliseEmail(admin.email)) redirect("/login");
  const requestHeaders = await headers();
  if (!await claimPatientAuth("login", email, requestHeaders)) return { ok: false, message: "Too many sign-in attempts. Please try again later." };
  let result;
  try {
    result = await getAuth().api.signInEmail({ headers: requestHeaders, body: {
      email, password, callbackURL: `/account?next=${encodeURIComponent(next)}`,
    } });
  } catch (error) {
    if (error instanceof APIError && error.body?.code === "EMAIL_NOT_VERIFIED") {
      return { ok: false, message: "Please confirm your email first — check your inbox for the link." };
    }
    return { ok: false, message: "Email or password is incorrect." };
  }
  await ensurePatientProfile(result.user);
  await linkGuestBookingsToUser({ email: result.user.email, userId: result.user.id });
  redirect(next);
}
