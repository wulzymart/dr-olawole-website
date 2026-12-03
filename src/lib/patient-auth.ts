import "server-only";
import { redirect } from "next/navigation";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createClient } from "./supabase/server";
import { createAdminClient } from "./supabase/admin";
import { normaliseEmail } from "./auth-validation";
import { createPatientProfile } from "./auth";
import type { Booking, PatientProfile } from "./types";

/**
 * Patient accounts. Patients sign up with email + password (separate from
 * the admin login), manage appointments from /account, and claim guest
 * bookings only after their email is verified.
 */

export function validatePatientSignup(
  email: string,
  password: string,
): { ok: true; email: string; password: string } | { ok: false; message: string } {
  const normalised = normaliseEmail(email);
  if (!normalised || !normalised.includes("@")) return { ok: false, message: "Enter a valid email address." };
  if (Array.from(password).length < 8) return { ok: false, message: "Use at least 8 characters for your password." };
  return { ok: true, email: normalised, password };
}

/**
 * Keeps redirect targets inside the app. External, protocol-relative, and
 * empty destinations fall back so a crafted ?next= cannot bounce a
 * patient off-site.
 */
export function safeNextPath(next: string | null | undefined, fallback: string): string {
  if (next && next.startsWith("/") && !next.startsWith("//")) return next;
  return fallback;
}

/**
 * Patient counterpart to `requireAdmin`. Returns the user's session client
 * (RLS applies) plus the user, or sends signed-out visitors to signup.
 */
export async function requirePatient(next = "/account"): Promise<{ supabase: SupabaseClient; user: User }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/signup?next=${encodeURIComponent(next)}`);
  return { supabase, user };
}

/** Reads the single profile row for an account. Null until signup creates it. */
export async function getPatientProfile(userId: string): Promise<PatientProfile | null> {
  const { data } = await createAdminClient().from("patient_profiles").select("*").eq("user_id", userId).maybeSingle();
  return (data as PatientProfile | null) ?? null;
}

/**
 * Links guest bookings to an account by email match, verified-email-only.
 * Returns the number of bookings claimed. Unverified accounts, unknown
 * accounts, and failures all resolve to 0 — this runs best-effort inside
 * `afterConfirmed`, which must never throw.
 */
export async function linkGuestBookingsToUser(args: { email: string; userId: string }): Promise<number> {
  const db = createAdminClient();

  const { data } = await db.auth.admin.getUserById(args.userId);
  if (!data.user || !data.user.email_confirmed_at) return 0;

  const { data: updated } = await db
    .from("bookings")
    .update({ user_id: args.userId })
    .eq("patient_email", normaliseEmail(args.email))
    .is("user_id", null)
    .select("id");
  return Array.isArray(updated) ? updated.length : 0;
}

/**
 * Best-effort claim used by `afterConfirmed`. Looks up the profile that
 * captured this email at signup, then delegates to the verified-email-only
 * link. Never throws.
 */
export async function tryClaimGuestBookingsForEmail(email: string): Promise<number> {
  try {
    const normalised = normaliseEmail(email);
    if (!normalised) return 0;
    const { data: profile } = await createAdminClient()
      .from("patient_profiles")
      .select("user_id")
      .eq("email", normalised)
      .maybeSingle();
    if (!profile) return 0;
    return await linkGuestBookingsToUser({ email: normalised, userId: profile.user_id as string });
  } catch {
    return 0;
  }
}

/**
 * Creates the one profile row for a fresh account (user_id PK enforces one
 * person per account). No-op when a profile already exists.
 */
export async function ensurePatientProfile(user: Pick<User, "id" | "email">, fullName?: string): Promise<void> {
  if (!user.email) return;
  const existing = await getPatientProfile(user.id);
  if (existing) return;
  await createPatientProfile({
    userId: user.id,
    email: normaliseEmail(user.email),
    fullName: fullName?.trim() ? fullName.trim() : null,
  });
}

/** Lists the account's bookings through the session client (RLS: own rows only). */
export async function getPatientBookings(supabase: SupabaseClient, userId: string): Promise<Booking[]> {
  const { data, error } = await supabase
    .from("bookings")
    .select("*")
    .eq("user_id", userId)
    .order("start_at", { ascending: true });
  if (error || !Array.isArray(data)) return [];
  return data as Booking[];
}

const INACTIVE_STATUSES: Booking["status"][] = ["cancelled", "expired", "completed", "no_show"];

/** Splits bookings into upcoming (live, future) and past, each time-sorted. */
export function partitionBookings(bookings: Booking[], nowIso?: string): { upcoming: Booking[]; past: Booking[] } {
  const now = nowIso ?? new Date().toISOString();
  const upcoming: Booking[] = [];
  const past: Booking[] = [];
  for (const b of bookings) {
    if (INACTIVE_STATUSES.includes(b.status) || b.start_at < now) past.push(b);
    else upcoming.push(b);
  }
  upcoming.sort((a, b) => (a.start_at < b.start_at ? -1 : 1));
  past.sort((a, b) => (a.start_at > b.start_at ? -1 : 1));
  return { upcoming, past };
}
