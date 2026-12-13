import "server-only";
import { DateTime } from "luxon";
import { z } from "zod";
import { and, eq, gt, gte, inArray, lt, lte, ne, sql } from "drizzle-orm";
import { getDb } from "../db";
import { postgresCode } from "../db/errors";
import { availabilityExceptions, availabilityRules, bookings, privateSettings, services, siteSettings } from "../db/schema";
import { randomToken, safeEqual } from "../crypto";
import { priceFor } from "../money";
import { computeSlots, windowsForDay } from "./slots";
import { loadScheduleBlocks } from "./schedule-blocks";
import { isGridZoned } from "./grid";
import { getSecret } from "../secrets";
import { notifyDoctor, notifyPatient } from "../notify/send";
import { confirmationMessage } from "../notify/templates";
import { tryClaimGuestBookingsForEmail } from "../patient-auth";
import { paystackRefund } from "../payments/paystack";
import { flutterwaveRefund } from "../payments/flutterwave";
import { DEFAULT_SITE } from "../data";
import type { Booking, Currency, PaymentMethod, PrivateSettings, RefundStatus, Service } from "../types";

export const LIVE_STATUSES = ["pending_payment", "awaiting_verification", "confirmed"] as const;

export async function loadSettings() {
  const db = getDb();
  const [[site], [priv]] = await Promise.all([
    db.select().from(siteSettings).where(eq(siteSettings.id, 1)),
    db.select().from(privateSettings).where(eq(privateSettings.id, 1)),
  ]);
  if (!priv) throw new Error("Booking settings are missing.");
  return { site: { ...DEFAULT_SITE, ...site }, priv };
}

export async function expireStaleHolds(): Promise<number> {
  const { rows } = await getDb().execute<{ expired: number }>(sql`select public.expire_stale_holds() as expired`);
  return rows[0].expired;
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

export async function availableSlots(service: Pick<Service, "duration_minutes">, from: string, to: string, excludeBookingId?: string) {
  const db = getDb();
  const { site, priv } = await loadSettings();
  await expireStaleHolds();
  const range = {
    from: DateTime.fromISO(from, { zone: site.timezone }).startOf("day").minus({ days: 1 }).toUTC().toISO()!,
    to: DateTime.fromISO(to, { zone: site.timezone }).endOf("day").plus({ days: 1 }).toUTC().toISO()!,
  };
  const [rules, exceptions, busy, blocks] = await Promise.all([
    db.select().from(availabilityRules),
    db.select().from(availabilityExceptions)
      .where(and(gte(availabilityExceptions.on_date, from), lte(availabilityExceptions.on_date, to))),
    db.select({ start_at: bookings.start_at, end_at: bookings.end_at }).from(bookings)
      .where(and(inArray(bookings.status, LIVE_STATUSES), lt(bookings.start_at, range.to),
        gt(bookings.end_at, range.from), excludeBookingId ? ne(bookings.id, excludeBookingId) : undefined)),
    loadScheduleBlocks(db, from, to),
  ]);
  return computeSlots({
    tz: site.timezone,
    rules,
    exceptions,
    blocks,
    busy,
    now: DateTime.now(),
    durationMinutes: service.duration_minutes,
    bufferMinutes: priv.buffer_minutes,
    minNoticeHours: priv.min_notice_hours,
    maxAdvanceDays: priv.max_advance_days,
    from,
    to,
  });
}

/**
 * True when the current time falls inside one of today's working windows
 * (site time zone, honoring a day exception). This is a presence label for
 * the home page, not a promise that a slot can start this minute: minimum
 * notice and existing bookings are not considered.
 */
export async function openNow(tz: string): Promise<boolean> {
  const db = getDb();
  const now = DateTime.now().setZone(tz);
  const today = now.toFormat("yyyy-MM-dd");
  const [rules, exceptions] = await Promise.all([
    db.select().from(availabilityRules),
    db.select().from(availabilityExceptions).where(eq(availabilityExceptions.on_date, today)),
  ]);
  return windowsForDay(now, rules, exceptions).some((w) => {
    const start = DateTime.fromISO(`${today}T${w.start.slice(0, 5)}`, { zone: tz });
    const end = DateTime.fromISO(`${today}T${w.end.slice(0, 5)}`, { zone: tz });
    return now >= start && now < end;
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
  const db = getDb();
  const { site, priv } = await loadSettings();
  const [svc] = await db.select().from(services)
    .where(and(eq(services.id, input.serviceId), eq(services.is_active, true)));
  if (!svc) return { ok: false, error: "That consultation type is no longer available." };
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
  const row: typeof bookings.$inferInsert = {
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

  let booking: Booking;
  try {
    [booking] = await db.insert(bookings).values(row).returning();
  } catch (error) {
    const code = postgresCode(error);
    if (code === "23P01") return { ok: false, error: "That time has just been taken. Please choose another.", field: "start" };
    console.error("Could not insert booking", code);
    return { ok: false, error: "We could not save your booking. Please try again." };
  }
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
  const db = getDb();
  const [fresh] = await db.select().from(bookings).where(eq(bookings.id, b.id));
  const current = fresh ?? b;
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
  const result = await getDb().transaction(async (tx) => {
    const [booking] = await tx.select().from(bookings)
      .where(eq(bookings.reference, args.reference)).for("update");
    if (!booking) return { outcome: "rejected", reason: "unknown reference" } as const;
    if (booking.payment_method === "bank_transfer") {
      return { outcome: "rejected", reason: "bank_transfer settles on the dashboard" } as const;
    }
    if (booking.payment_method !== args.provider) {
      return { outcome: "rejected", reason: "unexpected payment provider" } as const;
    }
    if (booking.payment_status === "paid" || booking.payment_status === "refunded") {
      return { outcome: "already", booking } as const;
    }
    if (!Number.isSafeInteger(args.paidAmountMinor) || args.paidAmountMinor < booking.amount_minor ||
      typeof args.paidCurrency !== "string" || args.paidCurrency.toUpperCase() !== booking.currency) {
      await tx.update(bookings).set({ payment_status: "failed" }).where(eq(bookings.id, booking.id));
      return { outcome: "rejected", reason: "amount or currency mismatch" } as const;
    }

    const payment = {
      payment_status: "paid" as const,
      payment_reference: args.providerReference || args.reference,
      paid_at: new Date().toISOString(),
      hold_expires_at: null,
    };
    if (booking.status !== "cancelled") {
      try {
        // The savepoint isolates an exclusion conflict while the outer
        // transaction retains the booking lock and can still record payment.
        const [updated] = await tx.transaction((savepoint) =>
          savepoint.update(bookings).set({ ...payment, status: "confirmed" })
            .where(eq(bookings.id, booking.id)).returning(),
        );
        return { outcome: "confirmed", booking: updated } as const;
      } catch (error) {
        if (postgresCode(error) !== "23P01") throw error;
      }
    }

    const [updated] = await tx.update(bookings).set({
      ...payment,
      status: "cancelled",
      cancelled_reason: booking.cancelled_reason ?? "Paid after the slot was released",
      cancelled_at: booking.cancelled_at ?? payment.paid_at,
    }).where(eq(bookings.id, booking.id)).returning();
    return { outcome: "lost", booking: updated } as const;
  });

  if (result.outcome === "rejected") return { ok: false as const, reason: result.reason };
  if (result.outcome === "already") return { ok: true as const, booking: result.booking, already: true };
  const booking: Booking = result.booking;
  if (result.outcome === "lost") {
    await notifyDoctor(
      `Action needed: paid booking ${booking.reference} lost its slot`,
      `${booking.patient_name} paid after the slot was released. Rebook them or refund. Contact: ${booking.patient_email}, ${booking.patient_phone}`,
    );
    return { ok: false as const, reason: "slot lost after payment" };
  }
  await afterConfirmed(booking);
  return { ok: true as const, booking, already: false };
}

export async function getBookingByToken(reference: string, token: string): Promise<Booking | null> {
  if (!reference || !token) return null;
  const [booking] = await getDb().select().from(bookings).where(eq(bookings.reference, reference));
  return booking && safeEqual(booking.access_token, token) ? booking : null;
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
 * (paystack or flutterwave). A refused API call resolves
 * `manual` with a doctor alert, while a validation error (wrong method,
 * zero amount, never paid) records `failed`. Free bookings resolve
 * `succeeded` with no gateway call — nothing was ever charged.
 */
export async function executeRefund(booking: Booking, amountMinor: number): Promise<RefundStatus> {
  if (booking.refund_status === "succeeded") return "succeeded";

  const db = getDb();
  const record = async (status: RefundStatus, amount: number | null): Promise<RefundStatus> => {
    // A webhook or an administrator can update this booking while the
    // gateway request is in flight. Only replace the state we acted on.
    const [updated] = await db.update(bookings).set({
      refund_status: status,
      refund_amount_minor: amount,
      ...(status === "succeeded" && booking.amount_minor > 0 ? { payment_status: "refunded" as const } : {}),
    }).where(and(eq(bookings.id, booking.id), eq(bookings.status, booking.status),
      eq(bookings.payment_status, booking.payment_status), eq(bookings.refund_status, booking.refund_status)))
      .returning({ status: bookings.refund_status });
    if (!updated) {
      const [current] = await db.select({ status: bookings.refund_status }).from(bookings).where(eq(bookings.id, booking.id));
      return current?.status ?? "failed";
    }
    if (status === "manual") {
      await notifyDoctor(
        `Manual refund needed: ${booking.reference}`,
        `${booking.patient_name} (${booking.patient_email}, ${booking.patient_phone}) is owed ${booking.currency} ${(
          amountMinor / 100
        ).toFixed(2)} for cancelled booking ${booking.reference}. The gateway refund did not go through — refund from your provider dashboard, then mark it complete.`,
      );
    }
    return status;
  };

  if (booking.amount_minor === 0) return record("succeeded", 0);
  if (amountMinor <= 0 || booking.payment_status !== "paid") {
    return record("failed", amountMinor > 0 ? amountMinor : booking.refund_amount_minor ?? null);
  }
  if (booking.payment_method !== "paystack" && booking.payment_method !== "flutterwave") {
    return record("failed", amountMinor);
  }
  const refund =
    booking.payment_method === "paystack"
      ? await paystackRefund({ reference: booking.payment_reference ?? booking.reference, amountMinor })
      : await flutterwaveRefund({ reference: booking.payment_reference ?? booking.reference, amountMinor });
  return record(refund.ok ? "succeeded" : "manual", amountMinor);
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

function bookingScope(bookingId: string, actor: "patient" | "doctor", actorUserId?: string) {
  return and(eq(bookings.id, bookingId),
    actor === "patient" ? (actorUserId ? eq(bookings.user_id, actorUserId) : sql`false`) : undefined);
}

async function loadBookingForRules(bookingId: string, actor: "patient" | "doctor", actorUserId?: string): Promise<Booking> {
  const [booking] = await getDb().select().from(bookings).where(bookingScope(bookingId, actor, actorUserId));
  if (!booking) throw notFoundError();
  return booking;
}

function unchangedBooking(booking: Booking, actor: "patient" | "doctor", actorUserId?: string) {
  return and(bookingScope(booking.id, actor, actorUserId), eq(bookings.status, booking.status),
    eq(bookings.start_at, booking.start_at), eq(bookings.payment_status, booking.payment_status));
}

/** The new start must pass the same grid + slot-free checks as a fresh booking. */
async function assertSlotFree(service: Pick<Service, "duration_minutes">, booking: Booking, newStartIso: string) {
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

  const db = getDb();
  const [serviceRow] = booking.service_id
    ? await db.select({ duration_minutes: services.duration_minutes }).from(services).where(eq(services.id, booking.service_id))
    : [];
  const service = serviceRow ?? { duration_minutes: booking.duration_minutes };
  const { start, duration } = await assertSlotFree(service, booking, args.newStartIso);

  const patch = {
    start_at: start.toISO()!,
    end_at: start.plus({ minutes: duration }).toISO()!,
    calendar_status: "pending" as const,
    calendar_attempts: 0,
    // A new time needs fresh reminders: the old "sent" marks belong to the
    // old slot. Centralised here so patient and doctor moves both reset.
    reminders_sent: {},
  };
  let moved: Booking;
  try {
    [moved] = await db.update(bookings).set(patch)
      .where(unchangedBooking(booking, args.actor, args.actorUserId)).returning();
  } catch (error) {
    if (postgresCode(error) === "23P01") throw new Error("That time has just been taken. Please choose another.");
    throw new Error("We could not move your booking. Please try again.");
  }
  if (!moved) throw new Error("We could not move your booking. Please try again.");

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
  reason?: string;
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
    cancelled_by: args.actor,
    cancelled_at: new Date().toISOString(),
    ...(args.reason ? { cancelled_reason: args.reason } : {}),
    ...(booking.google_event_id ? { calendar_status: "pending" as const, calendar_attempts: 0 } : {}),
    refund_amount_minor: refundMinor,
    refund_status: "none" as const,
    hold_expires_at: null,
  };
  let cancelled: Booking;
  try {
    [cancelled] = await getDb().update(bookings).set(patch)
      .where(unchangedBooking(booking, args.actor, args.actorUserId)).returning();
  } catch {
    throw new Error("We could not cancel your booking. Please try again.");
  }
  if (!cancelled) throw new Error("We could not cancel your booking. Please try again.");

  if (args.sync) {
    try {
      await args.sync.onCancelled(cancelled);
    } catch {
      // Best-effort: the cancellation stands, the calendar catches up later.
    }
  }
  return { ok: true, refundMinor };
}
