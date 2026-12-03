"use server";

import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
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
import { paystackInitialize } from "@/lib/payments/paystack";
import { flutterwaveInitialize } from "@/lib/payments/flutterwave";
import { cancellationMessage, rescheduleMessage } from "@/lib/notify/templates";
import { notifyDoctor, notifyPatient } from "@/lib/notify/send";
import { siteUrl } from "@/lib/utils";
import type { Booking, PaymentMethod, Service } from "@/lib/types";

const range = z.object({
  serviceId: z.uuid(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

/** Public: open times for one consultation type across a date range. */
export async function getSlots(raw: z.infer<typeof range>) {
  const parsed = range.safeParse(raw);
  if (!parsed.success) return { slots: {} as Record<string, string[]> };
  const { data } = await createAdminClient().from("services").select("*").eq("id", parsed.data.serviceId).eq("is_active", true).maybeSingle();
  if (!data) return { slots: {} };
  // Cap the window so the endpoint cannot be used to scan far into the future.
  const to = new Date(Math.min(Date.parse(parsed.data.to), Date.parse(parsed.data.from) + 62 * 86_400_000));
  return { slots: await availableSlots(data as Service, parsed.data.from, to.toISOString().slice(0, 10)) };
}

/** Public: the payment methods usable for the visitor's currency. */
export async function getCheckoutOptions() {
  const currency = await getVisitorCurrency();
  const { priv } = await loadSettings();
  return { currency, methods: await enabledMethods(priv, currency) };
}

export type SubmitResult = { ok: true; redirect: string } | { ok: false; error: string; field?: string };

export async function submitBooking(raw: unknown): Promise<SubmitResult> {
  const parsed = bookingInput.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: issue.message, field: String(issue.path[0] ?? "") };
  }
  const input = parsed.data;
  const currency = await getVisitorCurrency(); // decided on the server from the visitor's location
  const created = await createBooking(input, currency);
  if (!created.ok) return created;

  const b = created.booking;
  const page = `${siteUrl()}/booking/${b.reference}?t=${b.access_token}`;
  if (!created.needsPayment) return { ok: true, redirect: page };

  const db = createAdminClient();
  try {
    if (input.method === "paystack") {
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
    if (input.method === "flutterwave") {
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
  } catch (e) {
    // Release the slot straight away if the payment provider could not start.
    await db.from("bookings").update({ status: "cancelled", cancelled_reason: "Payment could not be started", cancelled_at: new Date().toISOString() }).eq("id", b.id);
    console.error("payment init failed", e);
    return { ok: false, error: "We could not start the payment. Please try another method or try again shortly." };
  }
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
  const db = createAdminClient();
  const { error } = await db
    .from("bookings")
    .update({
      status: "awaiting_verification",
      payment_status: "pending_verification",
      // Keep the time held for as long as a transfer can take to show up.
      hold_expires_at: null,
      payment_reference: transferNote.trim().slice(0, 200) || null,
    })
    .eq("id", b.id);
  if (error) return { ok: false as const, error: "Could not record your transfer. Please try again." };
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
  const { data } = await createAdminClient().from("bookings").select("service_id, service_name, duration_minutes").eq("id", parsed.data.bookingId).eq("user_id", user.id).maybeSingle();
  if (!data) return { error: "That booking could not be found." };
  const row = data as { service_id: string | null; service_name: string; duration_minutes: number };
  const db = createAdminClient();
  const { data: service } = row.service_id
    ? await db.from("services").select("*").eq("id", row.service_id).eq("is_active", true).maybeSingle()
    : { data: null };
  const svc = (service ?? { duration_minutes: row.duration_minutes }) as Service;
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
      const moved = (await createAdminClient().from("bookings").select("*").eq("id", booking.id).maybeSingle()).data as Booking | null;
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
        const { data } = await createAdminClient().from("bookings").select("*").eq("id", parsed.data.bookingId).maybeSingle();
        if (data) await executeRefund(data as Booking, result.refundMinor);
      } catch {
        // Best-effort: the cancellation stands; the refund row keeps its
        // "none" state and the doctor picks it up from the dashboard.
      }
    }
    try {
      const { site, priv } = await loadSettings();
      const { data } = await createAdminClient().from("bookings").select("*").eq("id", parsed.data.bookingId).maybeSingle();
      const cancelled = data as Booking | null;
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

