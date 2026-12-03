import "server-only";
import { DateTime } from "luxon";
import { z } from "zod";
import { createAdminClient } from "../supabase/admin";
import { randomToken } from "../crypto";
import { priceFor } from "../money";
import { computeSlots, type Exception, type Rule } from "./slots";
import { isGridZoned } from "./grid";
import { getSecret } from "../secrets";
import { notifyDoctor, notifyPatient } from "../notify/send";
import { confirmationMessage } from "../notify/templates";
import { tryClaimGuestBookingsForEmail } from "../patient-auth";
import { paystackRefund } from "../payments/paystack";
import { flutterwaveRefund } from "../payments/flutterwave";
import { DEFAULT_SITE } from "../data";
import type { Booking, Currency, PaymentMethod, PrivateSettings, RefundStatus, Service, SiteSettings } from "../types";

export const LIVE_STATUSES = ["pending_payment", "awaiting_verification", "confirmed"] as const;

export async function loadSettings() {
  const db = createAdminClient();
  const [{ data: site }, { data: priv }] = await Promise.all([
    db.from("site_settings").select("*").eq("id", 1).maybeSingle(),
    db.from("private_settings").select("*").eq("id", 1).maybeSingle(),
  ]);
  return {
    site: { ...DEFAULT_SITE, ...(site ?? {}) } as SiteSettings,
    priv: priv as PrivateSettings,
  };
}

/**
 * Which payment methods can actually be used right now (switched on and keyed).
 * Gateway-only: bank transfer is never offered — legacy rows still carry the
 * value in the database, but no checkout path accepts it. `display_mode`
 * narrows the choice: "both" lets the patient pick among keyed gateways,
 * while a single-gateway mode blocks paid booking when that gateway is
 * unusable (misconfiguration must not silently fall back to the other
 * gateway).
 */
export async function enabledMethods(priv: PrivateSettings, currency: Currency) {
  const mode = priv.payments.display_mode ?? "both";
  const paystackLive = mode !== "flutterwave_only" && priv.payments.paystack && (await getSecret("paystack_secret"));
  const flutterwaveLive =
    mode !== "paystack_only" && priv.payments.flutterwave && (await getSecret("flutterwave_secret"));
  const methods: PaymentMethod[] = [];
  if (paystackLive) methods.push("paystack");
  if (flutterwaveLive) methods.push("flutterwave");
  // Currency is kept in the signature: Task 4/6 consume it and it documents
  // that paid bookings are gateway-charged in the visitor's currency.
  void currency;
  return methods;
}

export async function availableSlots(service: Service, from: string, to: string, excludeBookingId?: string) {
  const db = createAdminClient();
  const { site, priv } = await loadSettings();
  await db.rpc("expire_stale_holds");
  const range = {
    from: DateTime.fromISO(from, { zone: site.timezone }).startOf("day").minus({ days: 1 }).toUTC().toISO()!,
    to: DateTime.fromISO(to, { zone: site.timezone }).endOf("day").plus({ days: 1 }).toUTC().toISO()!,
  };
  const busyQuery = db
    .from("bookings")
    .select("start_at, end_at")
    .in("status", [...LIVE_STATUSES])
    .lt("start_at", range.to)
    .gt("end_at", range.from);
  // When moving a booking, its own current hold must not block the new time.
  const busyFiltered = excludeBookingId ? busyQuery.neq("id", excludeBookingId) : busyQuery;
  const [{ data: rules }, { data: exceptions }, { data: busy }] = await Promise.all([
    db.from("availability_rules").select("weekday, start_time, end_time"),
    db.from("availability_exceptions").select("on_date, is_closed, start_time, end_time").gte("on_date", from).lte("on_date", to),
    busyFiltered,
  ]);
  return computeSlots({
    tz: site.timezone,
    rules: (rules ?? []) as Rule[],
    exceptions: (exceptions ?? []) as Exception[],
    busy: busy ?? [],
    now: DateTime.now(),
    durationMinutes: service.duration_minutes,
    bufferMinutes: priv.buffer_minutes,
    minNoticeHours: priv.min_notice_hours,
    maxAdvanceDays: priv.max_advance_days,
    from,
    to,
  });
}

export const bookingInput = z.object({
  serviceId: z.uuid(),
  start: z.iso.datetime(),
  mode: z.enum(["meet", "phone", "whatsapp"]),
  method: z.enum(["paystack", "flutterwave"]).optional(),
  name: z.string().trim().min(2, "Enter your full name").max(120),
  email: z.email("Enter a valid email address").max(200),
  phone: z
    .string()
    .trim()
    .min(7, "Enter a phone number we can reach")
    .max(30)
    .regex(/^[+\d][\d\s()-]{5,}$/, "Enter a valid phone number"),
  whatsapp: z.string().trim().max(30).optional().or(z.literal("")),
  reason: z.string().trim().max(1500).optional().or(z.literal("")),
  timezone: z.string().max(64).optional(),
  consent: z.literal(true, { error: "Please accept the terms to continue" }),
  age: z.number().int().min(0).max(120),
  gender: z.enum(["Female", "Male", "Other", "Prefer not to say"]),
  address: z.string().trim().min(5).max(300),
});
export type BookingInput = z.infer<typeof bookingInput>;

function newReference() {
  const alphabet = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
  let s = "";
  for (const b of crypto.getRandomValues(new Uint8Array(8))) s += alphabet[b % alphabet.length];
  return `CON-${s}`;
}

export type CreateResult =
  | { ok: true; booking: Booking; needsPayment: boolean }
  | { ok: false; error: string; field?: string };

export async function createBooking(input: BookingInput, currency: Currency): Promise<CreateResult> {
  const db = createAdminClient();
  const { site, priv } = await loadSettings();
  await db.rpc("expire_stale_holds");

  const { data: service } = await db.from("services").select("*").eq("id", input.serviceId).eq("is_active", true).maybeSingle();
  if (!service) return { ok: false, error: "That consultation type is no longer available." };
  const svc = service as Service;
  if (!svc.modes.includes(input.mode)) return { ok: false, error: "That way of meeting is not offered for this consultation.", field: "mode" };

  // The slot must still be offered: re-derive it on the server, never trust the client.
  const startLocal = DateTime.fromISO(input.start).setZone(site.timezone);
  if (!isGridZoned(input.start, site.timezone)) {
    return { ok: false, error: "Times step every 15 minutes. Please choose an offered time.", field: "start" };
  }
  const day = startLocal.toFormat("yyyy-MM-dd");
  const slots = await availableSlots(svc, day, day);
  const wanted = DateTime.fromISO(input.start).toUTC().toISO()!;
  if (!(slots[day] ?? []).includes(wanted)) {
    return { ok: false, error: "That time has just been taken. Please choose another.", field: "start" };
  }

  const price = priceFor(svc, currency);
  const free = price.minor === 0;
  if (!free) {
    const methods = await enabledMethods(priv, price.currency);
    if (!input.method || !methods.includes(input.method)) {
      return { ok: false, error: "Choose one of the available payment methods.", field: "method" };
    }
  }

  const start = DateTime.fromISO(input.start).toUTC();
  const holdMinutes = priv.hold_minutes;
  const row = {
    reference: newReference(),
    access_token: randomToken(),
    service_id: svc.id,
    service_name: svc.name,
    duration_minutes: svc.duration_minutes,
    amount_minor: price.minor,
    currency: price.currency,
    patient_name: input.name,
    patient_email: input.email.toLowerCase(),
    patient_phone: input.phone,
    patient_whatsapp: input.whatsapp || null,
    patient_age: input.age,
    patient_gender: input.gender,
    patient_address: input.address,
    reason: input.reason || null,
    meeting_mode: input.mode,
    patient_timezone: input.timezone ?? null,
    consent_at: new Date().toISOString(),
    start_at: start.toISO()!,
    end_at: start.plus({ minutes: svc.duration_minutes }).toISO()!,
    status: free ? "confirmed" : "pending_payment",
    payment_status: free ? "waived" : "unpaid",
    payment_method: free ? "free" : input.method,
    hold_expires_at: free ? null : DateTime.now().plus({ minutes: holdMinutes }).toUTC().toISO(),
    meeting_url: null, // link-pending: the calendar sync mints the fresh Meet link, never the shared permanent one.
  };

  const { data, error } = await db.from("bookings").insert(row).select("*").single();
  if (error) {
    // 23P01 = exclusion violation: someone else took the slot a moment ago.
    if (error.code === "23P01") return { ok: false, error: "That time has just been taken. Please choose another.", field: "start" };
    console.error("createBooking", error);
    return { ok: false, error: "We could not save your booking. Please try again." };
  }
  const booking = data as Booking;
  if (free) await afterConfirmed(booking);
  return { ok: true, booking, needsPayment: !free };
}

/** Sends confirmations and tells the doctor. Safe to call once per confirmation.
 * Claim runs best-effort first: when the patient verified their email and
 * later books as a guest, this visit links the new booking to their
 * account. It never throws, so confirmation emails always go out. Calendar
 * sync follows best-effort: a Google failure keeps the booking confirmed,
 * flags `pending`, queues a retry, and alerts the doctor. The row is
 * re-read after the sync attempt so the email carries the fresh Meet link
 * and the doctor mail reports the real calendar status. */
export async function afterConfirmed(b: Booking) {
  try {
    await tryClaimGuestBookingsForEmail(b.patient_email);
  } catch {
    // Best-effort claim: confirmation emails must still go out.
  }
  const { site, priv } = await loadSettings();
  // Every confirmed booking is mirrored to the dedicated Google Calendar:
  // meet-mode events carry the fresh Meet link, phone/WhatsApp events carry
  // the call details in the description so nothing confirmed stays invisible.
  try {
    const { syncAfterConfirmed } = await import("../google/calendar");
    await syncAfterConfirmed(b);
  } catch {
    // Best-effort: the booking stands, the retry queue picks it up.
  }
  const db = createAdminClient();
  const { data: fresh } = await db.from("bookings").select("*").eq("id", b.id).maybeSingle();
  const current = (fresh as Booking | null) ?? b;
  const msg = confirmationMessage(current, site, current.meeting_url ?? "", priv.phone_instructions);
  await notifyPatient(
    priv,
    { email: current.patient_email, whatsapp: current.patient_whatsapp, phone: current.patient_phone },
    { ...msg, ics: { filename: `${current.reference}.ics`, content: msg.ics } },
  );
  const calendarLine =
    current.calendar_status === "synced"
      ? "Google Calendar: synced"
      : "Google Calendar: pending — the event will be retried automatically";
  await notifyDoctor(
    `New booking: ${current.patient_name}`,
    `${current.service_name} on ${DateTime.fromISO(current.start_at).setZone(site.timezone).toFormat("ccc d LLL, h:mm a")}\nReference ${current.reference}\nContact: ${current.patient_email}, ${current.patient_phone}\nJoin: ${current.meeting_url ?? "link pending — sent once ready"}\n${calendarLine}`,
  );
}

/** Task 4's reschedule/cancel ports, implemented against Google Calendar. */
export { calendarSyncHooks } from "../google/calendar";

/**
 * Marks a booking paid after the provider has been asked directly (never
 * from a redirect alone). Idempotent, checks amount and currency.
 * Gateway-only: only paystack/flutterwave settle here. The provider's
 * transaction id is stored on `payment_reference` alongside our reference —
 * it is the key the refund call needs when the gateway dashboard shows a
 * different id from our booking reference.
 */
export async function settlePayment(args: {
  reference: string;
  provider: "paystack" | "flutterwave";
  paidAmountMinor: number;
  paidCurrency: string;
  providerReference?: string | null;
}) {
  const db = createAdminClient();
  const { data } = await db.from("bookings").select("*").eq("reference", args.reference).maybeSingle();
  if (!data) return { ok: false as const, reason: "unknown reference" };
  const b = data as Booking;
  if (b.payment_status === "paid") return { ok: true as const, booking: b, already: true };
  // Gateway-only: bank transfers confirm on the dashboard after the doctor
  // sees the money arrive. Reject gateway settle attempts for them so a
  // stray verify never flips a transfer booking to paid.
  if (b.payment_method === "bank_transfer") {
    return { ok: false as const, reason: "bank_transfer settles on the dashboard" };
  }

  if (args.paidAmountMinor < b.amount_minor || args.paidCurrency.toUpperCase() !== b.currency) {
    await db.from("bookings").update({ payment_status: "failed" }).eq("id", b.id);
    return { ok: false as const, reason: "amount or currency mismatch" };
  }

  const patch = {
    status: "confirmed" as const,
    payment_status: "paid" as const,
    payment_method: args.provider,
    // Provider transaction id when the verify call returned one; otherwise
    // our reference stays the refund key.
    payment_reference: args.providerReference || args.reference,
    paid_at: new Date().toISOString(),
    hold_expires_at: null,
  };
  const { data: updated, error } = await db.from("bookings").update(patch).eq("id", b.id).select("*").single();

  if (error?.code === "23P01") {
    // The hold lapsed and another patient took the slot. The money is real,
    // so record it and alert the doctor to rebook or refund.
    await db
      .from("bookings")
      .update({ payment_status: "paid", payment_reference: args.providerReference || args.reference, paid_at: patch.paid_at })
      .eq("id", b.id);
    await notifyDoctor(
      `Action needed: paid booking ${b.reference} lost its slot`,
      `${b.patient_name} paid after the hold expired and the time was taken. Rebook them or refund. Contact: ${b.patient_email}, ${b.patient_phone}`,
    );
    return { ok: false as const, reason: "slot lost after payment" };
  }
  if (error || !updated) return { ok: false as const, reason: "could not update booking" };

  await afterConfirmed(updated as Booking);
  return { ok: true as const, booking: updated as Booking, already: false };
}

export async function getBookingByToken(reference: string, token: string) {
  const { data } = await createAdminClient().from("bookings").select("*").eq("reference", reference).maybeSingle();
  if (!data) return null;
  const b = data as Booking;
  // Constant-time comparison avoids leaking the token through timing.
  const { safeEqual } = await import("../crypto");
  return safeEqual(b.access_token, token) ? b : null;
}

/**
 * What cancelling this booking owes back. Pure: inside24h means less than 24h
 * remain before the start. A patient cancelling inside 24h loses 20%; a free
 * booking refunds nothing; the doctor always refunds in full.
 */
export function refundDueMinor(booking: Booking, actor: "patient" | "doctor"): number {
  if (booking.amount_minor === 0) return 0;
  if (actor === "doctor") return booking.amount_minor;
  const inside24h = DateTime.fromISO(booking.start_at).toMillis() - Date.now() < 24 * 3600 * 1000;
  return inside24h ? Math.round(booking.amount_minor * 0.8) : booking.amount_minor;
}

/**
 * Runs a gateway refund for an already-cancelled booking and records the
 * outcome. The refund key is the provider transaction id stored at settle
 * (`payment_reference`), falling back to our reference for rows settled
 * before the transaction id was stored. Takes the booking's `payment_method`
 * (paystack or flutterwave) and never throws: a refused API call resolves
 * `manual` with a doctor alert, while a validation error (wrong method,
 * zero amount, never paid) records `failed`. Free bookings resolve
 * `succeeded` with no gateway call — nothing was ever charged.
 */
export async function executeRefund(booking: Booking, amountMinor: number): Promise<RefundStatus> {
  const db = createAdminClient();
  const record = async (status: RefundStatus, paymentStatus: Booking["payment_status"], refundAmountMinor?: number | null) => {
    await db
      .from("bookings")
      .update({
        refund_status: status,
        payment_status: paymentStatus,
        // Keep the owed amount on the row so markRefunded / markManualRefundComplete
        // reconcile by reference — a second click never double-refunds.
        ...(refundAmountMinor === undefined ? {} : { refund_amount_minor: refundAmountMinor }),
      })
      .eq("id", booking.id);
    return status;
  };
  if (booking.refund_status === "succeeded") return "succeeded";
  if (booking.amount_minor === 0) {
    return record("succeeded", booking.payment_status, 0);
  }
  if (amountMinor <= 0 || booking.payment_status !== "paid") {
    return record("failed", booking.payment_status, amountMinor > 0 ? amountMinor : booking.refund_amount_minor ?? null);
  }
  if (booking.payment_method !== "paystack" && booking.payment_method !== "flutterwave") {
    return record("failed", booking.payment_status, amountMinor);
  }
  const refund =
    booking.payment_method === "paystack"
      ? await paystackRefund({ reference: booking.payment_reference ?? booking.reference, amountMinor })
      : await flutterwaveRefund({ reference: booking.payment_reference ?? booking.reference, amountMinor });
  if (refund.ok) return record("succeeded", "refunded", amountMinor);
  await notifyDoctor(
    `Manual refund needed: ${booking.reference}`,
    `${booking.patient_name} (${booking.patient_email}, ${booking.patient_phone}) is owed ${booking.currency} ${(
      amountMinor / 100
    ).toFixed(2)} for cancelled booking ${booking.reference}. The gateway refund did not go through — refund from your provider dashboard, then mark it complete.`,
  );
  return record("manual", booking.payment_status, amountMinor);
}

export type CalendarSyncHooks = {
  onRescheduled(b: Booking): Promise<void>;
  onCancelled(b: Booking): Promise<void>;
};

const RESCHEDULABLE_DOCTOR: Booking["status"][] = ["confirmed", "pending_payment", "awaiting_verification", "no_show"];
const CANCELLABLE_DOCTOR: Booking["status"][] = ["confirmed", "pending_payment", "awaiting_verification", "no_show"];

function notFoundError(): Error {
  return new Error("Booking not found.");
}

function pastError(): Error {
  return new Error("That appointment has already passed. Please create a new booking instead.");
}

function terminalError(): Error {
  return new Error("That booking can no longer be moved. Please create a new booking instead.");
}

async function loadBookingForRules(bookingId: string, actor: "patient" | "doctor", actorUserId?: string) {
  const { data } = await createAdminClient().from("bookings").select("*").eq("id", bookingId).maybeSingle();
  if (!data) throw notFoundError();
  const booking = data as Booking;
  if (actor === "patient" && booking.user_id !== actorUserId) throw notFoundError();
  return booking;
}

/** The new start must pass the same grid + slot-free checks as a fresh booking. */
async function assertSlotFree(service: Service, booking: Booking, newStartIso: string) {
  const { site } = await loadSettings();
  if (!isGridZoned(newStartIso, site.timezone)) {
    throw new Error("Times step every 15 minutes. Please choose an offered time.");
  }
  const day = DateTime.fromISO(newStartIso).setZone(site.timezone).toFormat("yyyy-MM-dd");
  const slots = await availableSlots(service, day, day, booking.id);
  const wanted = DateTime.fromISO(newStartIso).toUTC().toISO()!;
  if (!(slots[day] ?? []).includes(wanted)) {
    throw new Error("That time has just been taken. Please choose another.");
  }
  return { start: DateTime.fromISO(newStartIso).toUTC(), duration: booking.duration_minutes };
}

/**
 * Moves a booking to a new start, preserving duration. Patient moves need a
 * confirmed booking at least 5h away; the doctor can move any upcoming
 * confirmed / link-pending / no-show at any time before the start. The
 * calendar is flagged pending for Task 5 to pick up; `sync` is best-effort
 * and never fails the move. Task 6 calls this for doctor reschedules.
 */
export async function rescheduleBooking(args: {
  bookingId: string;
  actor: "patient" | "doctor";
  actorUserId?: string;
  newStartIso: string;
  sync?: CalendarSyncHooks;
}): Promise<{ ok: true; booking: Booking }> {
  const booking = await loadBookingForRules(args.bookingId, args.actor, args.actorUserId);

  if (new Date(booking.start_at).getTime() <= Date.now()) throw pastError();

  if (args.actor === "patient") {
    if (booking.status !== "confirmed") {
      throw new Error("Only confirmed bookings can be rescheduled. Please create a new booking instead.");
    }
    if (new Date(booking.start_at).getTime() - Date.now() < 5 * 3600 * 1000) {
      throw new Error("You can reschedule up to 5 hours before your appointment.");
    }
  } else {
    if (!RESCHEDULABLE_DOCTOR.includes(booking.status)) throw terminalError();
  }

  const db = createAdminClient();
  const serviceRow = booking.service_id
    ? await db.from("services").select("*").eq("id", booking.service_id).maybeSingle()
    : { data: null };
  const service = (serviceRow.data ?? {
    id: booking.service_id ?? "",
    duration_minutes: booking.duration_minutes,
  }) as Service;
  const { start, duration } = await assertSlotFree(service, booking, args.newStartIso);

  const patch = {
    start_at: start.toISO()!,
    end_at: start.plus({ minutes: duration }).toISO()!,
    calendar_status: "pending" as const,
    // A new time needs fresh reminders: the old "sent" marks belong to the
    // old slot. Centralised here so patient and doctor moves both reset.
    reminders_sent: {},
  };
  const { data: updated, error } = await db.from("bookings").update(patch).eq("id", booking.id).select("*").single();
  if (error || !updated) throw new Error("We could not move your booking. Please try again.");
  const moved = updated as Booking;

  if (args.sync) {
    try {
      await args.sync.onRescheduled(moved);
    } catch {
      // Best-effort: the move stands, the calendar catches up later.
    }
  }
  return { ok: true, booking: moved };
}

/**
 * Cancels a booking and computes what is owed back. Patients can only cancel
 * confirmed bookings (link-pending holds expire on their own); the doctor can
 * cancel any upcoming live booking. Task 6 executes the gateway refund — this
 * only records `refund_status: "none"`. Task 6 calls this for doctor cancels.
 */
export async function cancelBooking(args: {
  bookingId: string;
  actor: "patient" | "doctor";
  actorUserId?: string;
  sync?: CalendarSyncHooks;
}): Promise<{ ok: true; refundMinor: number }> {
  const booking = await loadBookingForRules(args.bookingId, args.actor, args.actorUserId);

  if (new Date(booking.start_at).getTime() <= Date.now()) throw pastError();

  if (args.actor === "patient") {
    if (booking.status !== "confirmed") {
      throw new Error("This booking cannot be cancelled. Pending holds expire on their own.");
    }
  } else {
    if (!CANCELLABLE_DOCTOR.includes(booking.status)) throw terminalError();
  }

  const refundMinor = refundDueMinor(booking, args.actor);
  const patch = {
    status: "cancelled" as const,
    cancelled_by: args.actor as Booking["cancelled_by"],
    refund_amount_minor: refundMinor,
    refund_status: "none" as const,
    hold_expires_at: null,
  };
  const { data: updated, error } = await createAdminClient()
    .from("bookings")
    .update(patch)
    .eq("id", booking.id)
    .select("*")
    .single();
  if (error || !updated) throw new Error("We could not cancel your booking. Please try again.");
  const cancelled = updated as Booking;

  if (args.sync) {
    try {
      await args.sync.onCancelled(cancelled);
    } catch {
      // Best-effort: the cancellation stands, the calendar catches up later.
    }
  }
  return { ok: true, refundMinor };
}
