"use server";

import { z } from "zod";
import { headers } from "next/headers";
import { DateTime } from "luxon";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { bookings, services } from "@/lib/db/schema";
import {
  availableSlots,
  bookingInput,
  cancelBooking,
  createBooking,
  enabledMethods,
  executeRefund,
  getBookingByToken,
  loadSettings,
  rescheduleBooking,
} from "@/lib/booking/core";
import { getVisitorCurrency } from "@/lib/geo";
import { requirePatient } from "@/lib/patient-auth";
import { claimBooking } from "@/lib/auth-attempt-limit";
import { paystackInitialize } from "@/lib/payments/paystack";
import { flutterwaveInitialize } from "@/lib/payments/flutterwave";
import { cancellationMessage, rescheduleMessage } from "@/lib/notify/templates";
import { notifyDoctor, notifyPatient } from "@/lib/notify/send";
import { siteUrl } from "@/lib/site-url";
import type { Booking, PaymentMethod } from "@/lib/types";

const range = z.object({
  serviceId: z.uuid(),
  from: z.iso.date(),
  to: z.iso.date(),
});

/** Public: open times for one consultation type across a date range. */
export async function getSlots(raw: z.infer<typeof range>) {
  const parsed = range.safeParse(raw);
  if (!parsed.success) return { slots: {} as Record<string, string[]> };
  const [data] = await getDb().select().from(services)
    .where(and(eq(services.id, parsed.data.serviceId), eq(services.is_active, true)));
  if (!data) return { slots: {} };
  // Cap the window so the endpoint cannot be used to scan far into the future.
  const to = new Date(Math.min(Date.parse(parsed.data.to), Date.parse(parsed.data.from) + 62 * 86_400_000));
  return { slots: await availableSlots(data, parsed.data.from, to.toISOString().slice(0, 10)) };
}

/** Public: the payment methods usable for the visitor's currency. */
export async function getCheckoutOptions() {
  const currency = await getVisitorCurrency();
  const { priv } = await loadSettings();
  return { currency, methods: await enabledMethods(priv, currency) };
}

export type SubmitResult = { ok: true; redirect: string } | { ok: false; error: string; field?: string };

/** Starts the gateway checkout for an existing booking and returns where to send the patient. */
async function startCheckout(b: Booking, method: PaymentMethod): Promise<SubmitResult> {
  if (method === "paystack") {
    const r = await paystackInitialize({
      email: b.patient_email,
      amountMinor: b.amount_minor,
      currency: b.currency,
      reference: b.reference,
      callbackUrl: `${siteUrl()}/booking/callback?provider=paystack&t=${b.access_token}`,
      metadata: { booking_id: b.id },
    });
    return { ok: true, redirect: r.authorizationUrl };
  }
  if (method === "flutterwave") {
    const r = await flutterwaveInitialize({
      email: b.patient_email,
      name: b.patient_name,
      phone: b.patient_phone,
      amountMinor: b.amount_minor,
      currency: b.currency,
      reference: b.reference,
      redirectUrl: `${siteUrl()}/booking/callback?provider=flutterwave&t=${b.access_token}`,
      title: b.service_name,
    });
    return { ok: true, redirect: r.link };
  }
  // Gateway-only: the method is paystack or flutterwave by the time a paid
  // booking reaches here (createBooking rejects anything else), so falling
  // through means a stale client — never start a payment for it.
  return { ok: false, error: "Choose one of the available payment methods.", field: "method" };
}

export async function submitBooking(raw: unknown): Promise<SubmitResult> {
  const parsed = bookingInput.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: issue.message, field: String(issue.path[0] ?? "") };
  }
  const input = parsed.data;
  if (!await claimBooking(await headers())) {
    return { ok: false, error: "Too many booking attempts. Please try again in a few minutes." };
  }
  const currency = await getVisitorCurrency(); // decided on the server from the visitor's location
  const created = await createBooking(input, currency);
  if (!created.ok) return created;

  const b = created.booking;
  const page = `${siteUrl()}/booking/${b.reference}?t=${b.access_token}`;
  if (!created.needsPayment) return { ok: true, redirect: page };

  const db = getDb();
  try {
    if (input.method === "paystack" || input.method === "flutterwave") {
      return await startCheckout(b, input.method);
    }
    return { ok: false, error: "Choose one of the available payment methods.", field: "method" };
  } catch {
    // Release the slot straight away if the payment provider could not start.
    try {
      await db.update(bookings).set({
        status: "cancelled", cancelled_reason: "Payment could not be started", cancelled_at: new Date().toISOString(),
        hold_expires_at: null,
      }).where(and(eq(bookings.id, b.id), eq(bookings.status, "pending_payment")));
    } catch {
      console.error("Could not release the checkout hold. It will expire automatically.");
    }
    console.error("Payment checkout could not start.", input.method);
    return { ok: false, error: "We could not start the payment. Please try another method or try again shortly." };
  }
}

const resumeInput = z.object({
  reference: z.string().trim().min(1).max(64),
  token: z.string().trim().min(1).max(200),
  method: z.enum(["paystack", "flutterwave"]),
});

/**
 * Retries the gateway checkout for a booking whose payment did not go through.
 * The time is re-checked (the booking's own hold excluded) and the hold is
 * extended before payment starts, so a slow checkout does not lose the slot.
 */
export async function resumePayment(raw: unknown): Promise<SubmitResult> {
  const parsed = resumeInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "That booking could not be found." };
  const b = await getBookingByToken(parsed.data.reference, parsed.data.token);
  if (!b) return { ok: false, error: "That booking could not be found." };
  if (b.status !== "pending_payment" || b.payment_status !== "unpaid") {
    return { ok: false, error: "This booking is no longer waiting for payment." };
  }
  if (b.payment_method !== parsed.data.method) {
    return { ok: false, error: "That payment method does not match this booking." };
  }
  const { site, priv } = await loadSettings();
  if (!(await enabledMethods(priv, b.currency)).includes(parsed.data.method)) {
    return { ok: false, error: "That payment method is not available right now. Please contact the doctor." };
  }
  const [service] = b.service_id
    ? await getDb().select({ duration_minutes: services.duration_minutes }).from(services).where(eq(services.id, b.service_id))
    : [];
  const svc = service ?? { duration_minutes: b.duration_minutes };
  const siteDay = DateTime.fromISO(b.start_at).setZone(site.timezone).toFormat("yyyy-MM-dd");
  const slots = await availableSlots(svc, siteDay, siteDay, b.id);
  if (!(slots[siteDay] ?? []).includes(DateTime.fromISO(b.start_at).toUTC().toISO()!)) {
    return { ok: false, error: "That time is no longer available. Please choose another time." };
  }
  try {
    const [extended] = await getDb().update(bookings)
      .set({ hold_expires_at: DateTime.now().plus({ minutes: priv.hold_minutes }).toUTC().toISO() })
      .where(and(eq(bookings.id, b.id), eq(bookings.status, "pending_payment")))
      .returning();
    if (!extended) return { ok: false, error: "This booking is no longer waiting for payment." };
    return await startCheckout(extended, parsed.data.method);
  } catch {
    return { ok: false, error: "We could not start the payment. Please try again shortly." };
  }
}

/** Lets a patient give up a pending hold so the time can be booked again immediately. */
export async function releaseHold(reference: string, token: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const b = await getBookingByToken(reference, token);
  if (!b) return { ok: false, error: "That booking could not be found." };
  const [released] = await getDb().update(bookings).set({
    status: "cancelled",
    cancelled_reason: "Patient released the hold",
    cancelled_at: new Date().toISOString(),
    hold_expires_at: null,
  }).where(and(eq(bookings.id, b.id), eq(bookings.status, "pending_payment"))).returning({ id: bookings.id });
  if (!released) return { ok: false, error: "This booking is no longer waiting for payment." };
  return { ok: true };
}

export async function paymentMethodsFor(): Promise<PaymentMethod[]> {
  return (await getCheckoutOptions()).methods;
}

/** Legacy in-flight transfers only: new bookings are gateway-only (the
 * bookingInput enum rejects bank_transfer at creation), but rows created
 * before the gateway-only cutover still need this confirm path. */
export async function markTransferSent(reference: string, token: string, transferNote: string) {
  const b = await getBookingByToken(reference, token);
  if (!b) return { ok: false as const, error: "Booking not found." };
  if (b.payment_method !== "bank_transfer" || !["pending_payment"].includes(b.status)) {
    return { ok: false as const, error: "This booking is not waiting for a bank transfer." };
  }
  const db = getDb();
  const { priv } = await loadSettings();
  try {
    const [marked] = await db.update(bookings).set({
      status: "awaiting_verification",
      payment_status: "pending_verification",
      // Keep the time held for as long as a transfer can take to show up,
      // but not forever: the hold expires like any other.
      hold_expires_at: DateTime.now().plus({ hours: priv.bank_hold_hours }).toUTC().toISO(),
      payment_reference: transferNote.trim().slice(0, 200) || null,
    })
      .where(and(eq(bookings.id, b.id), eq(bookings.status, "pending_payment"),
        eq(bookings.payment_method, "bank_transfer")))
      .returning({ id: bookings.id });
    if (!marked) return { ok: false as const, error: "This booking is not waiting for a bank transfer." };
  } catch {
    return { ok: false as const, error: "Could not record your transfer. Please try again." };
  }
  await notifyDoctor(
    `Verify transfer: ${b.patient_name}`,
    `${b.patient_name} says they have sent ${b.reference}. Check your bank, then confirm the booking on the dashboard.`,
  );
  return { ok: true as const };
}

const moveInput = z.object({
  bookingId: z.uuid(),
  newStartIso: z.iso.datetime(),
});

/** Patient-scoped open times for moving one of their own bookings. The
 * booking's own current hold is excluded (so it never blocks itself), but
 * every other live hold still blocks — same rule as a fresh booking. */
export async function getRescheduleSlots(raw: unknown): Promise<{ slots: Record<string, string[]> } | { error: string }> {
  const parsed = z.object({ bookingId: z.uuid() }).and(range.omit({ serviceId: true })).safeParse(raw);
  if (!parsed.success) return { error: "Choose a date range." };
  const { user } = await requirePatient("/account");
  const db = getDb();
  const [row] = await db.select({ service_id: bookings.service_id, duration_minutes: bookings.duration_minutes })
    .from(bookings).where(and(eq(bookings.id, parsed.data.bookingId), eq(bookings.user_id, user.id)));
  if (!row) return { error: "That booking could not be found." };
  const [service] = row.service_id
    ? await db.select({ duration_minutes: services.duration_minutes }).from(services)
      .where(and(eq(services.id, row.service_id), eq(services.is_active, true)))
    : [];
  const svc = service ?? row;
  const cappedTo = new Date(Math.min(Date.parse(parsed.data.to), Date.parse(parsed.data.from) + 62 * 86_400_000));
  return { slots: await availableSlots(svc, parsed.data.from, cappedTo.toISOString().slice(0, 10), parsed.data.bookingId) };
}

/** Patient moves their own booking. Doctor moves are Task 6's (`doctorReschedule`).
 * The patient gets a reschedule email with the new .ics. */
export async function rescheduleAction(raw: unknown): Promise<SubmitResult> {
  const parsed = moveInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Choose an offered day and time." };
  const { user } = await requirePatient("/account");
  try {
    const { calendarSyncHooks } = await import("@/lib/google/calendar");
    const { booking } = await rescheduleBooking({ bookingId: parsed.data.bookingId, actor: "patient", actorUserId: user.id, newStartIso: parsed.data.newStartIso, sync: calendarSyncHooks });
    try {
      const { site, priv } = await loadSettings();
      const [moved] = await getDb().select().from(bookings)
        .where(and(eq(bookings.id, booking.id), eq(bookings.user_id, user.id)));
      const current = moved ?? booking;
      const msg = rescheduleMessage(current, site, current.meeting_url ?? "", priv.phone_instructions);
      await notifyPatient(
        priv,
        { email: current.patient_email, whatsapp: current.patient_whatsapp, phone: current.patient_phone },
        { ...msg, ics: { filename: `${current.reference}.ics`, content: msg.ics } },
      );
    } catch {
      // Best-effort: the move stands even if the mail fails.
    }
    return { ok: true, redirect: "/account" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "We could not move your booking. Please try again." };
  }
}

const cancelInput = z.object({ bookingId: z.uuid() });

export type CancelResult = { ok: true; refundMinor: number } | { ok: false; error: string };

/** Patient cancels their own booking. Doctor cancels are `doctorCancel` in the dashboard actions.
 * After the cancellation stands, the gateway refund runs best-effort: a
 * provider failure flags the booking for a manual refund but never
 * un-cancels it. The patient gets a cancellation email with the .ics, and
 * the doctor is told who cancelled. */
export async function cancelAction(raw: unknown): Promise<CancelResult> {
  const parsed = cancelInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "That booking could not be found." };
  const { user } = await requirePatient("/account");
  try {
    const { calendarSyncHooks } = await import("@/lib/google/calendar");
    const result = await cancelBooking({ bookingId: parsed.data.bookingId, actor: "patient", actorUserId: user.id, sync: calendarSyncHooks });
    if (result.refundMinor > 0) {
      try {
        const [data] = await getDb().select().from(bookings)
          .where(and(eq(bookings.id, parsed.data.bookingId), eq(bookings.user_id, user.id)));
        if (data) await executeRefund(data, result.refundMinor);
      } catch {
        // Best-effort: the cancellation stands; the refund row keeps its
        // "none" state and the doctor picks it up from the dashboard.
      }
    }
    try {
      const { site, priv } = await loadSettings();
      const [cancelled] = await getDb().select().from(bookings)
        .where(and(eq(bookings.id, parsed.data.bookingId), eq(bookings.user_id, user.id)));
      if (cancelled) {
        const msg = cancellationMessage(cancelled, site, { refundMinor: result.refundMinor });
        await notifyPatient(
          priv,
          { email: cancelled.patient_email, whatsapp: cancelled.patient_whatsapp, phone: cancelled.patient_phone },
          { ...msg, ics: { filename: `${cancelled.reference}.ics`, content: msg.ics } },
        );
        await notifyDoctor(
          `Cancelled by patient: ${cancelled.patient_name} (${cancelled.reference})`,
          `${cancelled.patient_name} cancelled ${cancelled.service_name} on ${cancelled.start_at}. Refund owed: ${result.refundMinor}. Contact: ${cancelled.patient_email}, ${cancelled.patient_phone}`,
        );
      }
    } catch {
      // Best-effort: the cancellation stands even if the mail fails.
    }
    return result;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "We could not cancel your booking. Please try again." };
  }
}

