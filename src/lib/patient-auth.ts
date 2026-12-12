import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getSessionUser, isBootstrapAdmin } from "./auth";
import { isValidEmail, normaliseEmail } from "./auth-validation";
import { getDb } from "./db";
import { bookings, patientProfiles, user } from "./db/schema";
import type { Booking, PatientProfile } from "./types";

export function validatePatientSignup(
  email: string, password: string,
): { ok: true; email: string; password: string } | { ok: false; message: string } {
  if (!isValidEmail(email)) return { ok: false, message: "Enter a valid email address." };
  if (Array.from(password).length < 8) return { ok: false, message: "Use at least 8 characters for your password." };
  return { ok: true, email: normaliseEmail(email), password };
}

export function safeNextPath(next: string | string[] | null | undefined, fallback: string) {
  // Search params can repeat (?next=a&next=b), which Next hands over as an array.
  const value = Array.isArray(next) ? next[0] : next;
  if (!value?.startsWith("/") || value.startsWith("//") || value.includes("\\") || Array.from(value).some(c => c.charCodeAt(0) < 32)) return fallback;
  return value;
}

export async function requirePatient(next = "/account", extra?: { error?: string; verified?: boolean }) {
  const user = await getSessionUser();
  if (!user?.emailVerified) {
    const query = new URLSearchParams({ next: safeNextPath(next, "/account") });
    if (extra?.error) query.set("error", extra.error);
    if (extra?.verified) query.set("verified", "1");
    redirect(`/signup?${query.toString()}`);
  }
  if (await isBootstrapAdmin(user.id)) redirect("/dashboard");
  return { user };
}

export async function getPatientProfile(userId: string): Promise<PatientProfile | null> {
  const [row] = await getDb().select().from(patientProfiles).where(eq(patientProfiles.user_id, userId));
  return row ?? null;
}

async function claimVerifiedBookings(email: string, userId?: string) {
  const normalised = normaliseEmail(email);
  try {
    // Verify the account and claim only unowned rows in the same SQL statement.
    const result = await getDb().update(bookings).set({ user_id: sql`${user.id}` }).from(user)
      .where(and(eq(user.emailVerified, true), eq(sql`lower(${user.email})`, normalised),
        userId ? eq(user.id, userId) : undefined, isNull(bookings.user_id),
        eq(sql`lower(${bookings.patient_email})`, normalised)))
      .returning({ id: bookings.id });
    return result.length;
  } catch {
    return 0;
  }
}

export function linkGuestBookingsToUser(args: { email: string; userId: string }) {
  return claimVerifiedBookings(args.email, args.userId);
}

export function tryClaimGuestBookingsForEmail(email: string) {
  return claimVerifiedBookings(email);
}

export function getPatientBookings(userId: string): Promise<Booking[]> {
  return getDb().select().from(bookings).where(eq(bookings.user_id, userId)).orderBy(asc(bookings.start_at));
}

export async function getPatientBooking(userId: string, bookingId: string): Promise<Booking | null> {
  if (!z.uuid().safeParse(bookingId).success) return null;
  const [row] = await getDb().select().from(bookings).where(and(eq(bookings.id, bookingId), eq(bookings.user_id, userId)));
  return row ?? null;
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
