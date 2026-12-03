import { beforeEach, describe, expect, it, vi } from "vitest";
import { DateTime } from "luxon";
import { createAdminClient } from "@/lib/supabase/admin";
import { bookingInput, cancelBooking, refundDueMinor, rescheduleBooking } from "./core";
import type { Booking, Service } from "@/lib/types";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const NOW = DateTime.fromISO("2026-12-03T12:00:00.000Z").toMillis();
vi.spyOn(Date, "now").mockReturnValue(NOW);

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

function booking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: "b1",
    reference: "CON-ABC123",
    access_token: "token",
    service_id: "svc-1",
    service_name: "Consultation",
    duration_minutes: 30,
    amount_minor: 10000,
    currency: "USD",
    patient_name: "Ada Patient",
    patient_email: "patient@example.com",
    patient_phone: "+2348000000000",
    patient_whatsapp: null,
    patient_age: 34,
    patient_gender: "Female",
    patient_address: "12 Allen Avenue, Ikeja, Lagos",
    reason: null,
    meeting_mode: "meet",
    patient_timezone: null,
    user_id: USER_ID,
    consent_at: "2026-11-01T10:00:00.000Z",
    start_at: "2026-12-10T10:00:00.000Z",
    end_at: "2026-12-10T10:30:00.000Z",
    status: "confirmed",
    payment_status: "paid",
    payment_method: "paystack",
    payment_reference: "CON-ABC123",
    paid_at: "2026-11-01T10:05:00.000Z",
    meeting_url: "https://meet.example/abc",
    google_event_id: null,
    calendar_status: "synced",
    hold_expires_at: null,
    reminders_sent: {},
    refund_status: "none",
    refund_amount_minor: null,
    cancelled_by: null,
    cancelled_reason: null,
    cancelled_at: null,
    created_at: "2026-11-01T10:00:00.000Z",
    ...overrides,
  };
}

const SERVICE = {
  id: "svc-1",
  name: "Follow-up",
  slug: "follow-up",
  summary: "",
  description: "",
  duration_minutes: 30,
  price_ngn_kobo: 250000,
  price_usd_cents: 10000,
  modes: ["meet"],
  is_active: true,
  sort_order: 0,
} as Service;

const SITE = { id: 1, timezone: "Africa/Lagos" };
const PRIV = {
  id: 1,
  buffer_minutes: 0,
  min_notice_hours: 0,
  max_advance_days: 30,
  hold_minutes: 30,
  bank_hold_hours: 12,
  default_meet_url: null,
  phone_instructions: null,
  payments: { paystack: true, flutterwave: false, display_mode: "both" },
  bank_details: {},
  google_calendar: null,
  notify: { email: false, whatsapp: false, reminder_hours: [] },
};
const RULES = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start_time: "00:00", end_time: "23:45" }));

type Chain = Record<string, ReturnType<typeof vi.fn>> & {
  maybeSingle: ReturnType<typeof vi.fn>;
  single: ReturnType<typeof vi.fn>;
  then: (resolve: (value: unknown) => unknown) => Promise<unknown>;
};

/** A chainable Supabase query builder with per-terminal resolve values. */
function shape(args: { maybe?: unknown; single?: unknown; list?: unknown }): Chain {
  const q = {} as Record<string, ReturnType<typeof vi.fn>>;
  for (const method of ["select", "update", "eq", "neq", "in", "lt", "gt", "gte", "lte", "order", "ilike", "is"]) {
    q[method] = vi.fn().mockReturnValue(q);
  }
  q.maybeSingle = vi.fn().mockResolvedValue({ data: args.maybe ?? null, error: null });
  q.single = vi.fn().mockResolvedValue({ data: args.single ?? null, error: null });
  const chain = q as Chain;
  (chain as unknown as Record<string, unknown>).then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({ data: args.list ?? [], error: null }).then(resolve);
  return chain;
}

function mockDb(opts: {
  booking?: Booking | null;
  service?: unknown;
  busy?: { start_at: string; end_at: string }[];
  updated?: unknown;
}) {
  const bookingsQ = shape({
    maybe: opts.booking ?? null,
    single: opts.updated ?? opts.booking ?? null,
    list: opts.busy ?? [],
  });
  const from = vi.fn((table: string) => {
    if (table === "bookings") return bookingsQ;
    if (table === "site_settings") return shape({ maybe: SITE });
    if (table === "private_settings") return shape({ maybe: PRIV });
    if (table === "services") return shape({ maybe: opts.service ?? SERVICE });
    if (table === "availability_rules") return shape({ list: RULES });
    if (table === "availability_exceptions") return shape({ list: [] });
    return shape({});
  });
  const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
  vi.mocked(createAdminClient).mockReturnValue({ from, rpc } as unknown as ReturnType<typeof createAdminClient>);
  return { from, rpc, bookingsQ };
}

function sync() {
  return {
    onRescheduled: vi.fn().mockResolvedValue(undefined),
    onCancelled: vi.fn().mockResolvedValue(undefined),
  };
}

const FAR_SLOT = "2026-12-11T10:00:00.000Z"; // Friday, on-grid, free in fixtures
const OFF_GRID = "2026-12-11T10:07:00.000Z";
const wantedIso = () => DateTime.fromISO(FAR_SLOT).toUTC().toISO()!;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("refundDueMinor", () => {
  const paid = (start_at: string) => booking({ amount_minor: 10000, start_at });

  it("charges the patient a 20% fee inside 24 hours", () => {
    expect(refundDueMinor(paid("2026-12-03T14:00:00.000Z"), "patient")).toBe(8000);
  });

  it("refunds the patient in full outside 24 hours", () => {
    expect(refundDueMinor(paid("2026-12-05T12:00:00.000Z"), "patient")).toBe(10000);
    expect(refundDueMinor(paid("2026-12-04T12:00:00.000Z"), "patient")).toBe(10000);
  });

  it("always refunds in full when the doctor cancels", () => {
    expect(refundDueMinor(paid("2026-12-03T14:00:00.000Z"), "doctor")).toBe(10000);
    expect(refundDueMinor(paid("2026-12-05T12:00:00.000Z"), "doctor")).toBe(10000);
  });

  it("refunds nothing for a free booking", () => {
    const free = booking({ amount_minor: 0, start_at: "2026-12-03T14:00:00.000Z" });
    expect(refundDueMinor(free, "patient")).toBe(0);
    expect(refundDueMinor(free, "doctor")).toBe(0);
  });
});

describe("bookingInput biodata", () => {
  const base = {
    serviceId: "11111111-1111-4111-8111-111111111111",
    start: "2026-12-10T10:00:00.000Z",
    mode: "meet",
    name: "Ada Patient",
    email: "patient@example.com",
    phone: "+2348000000000",
    consent: true,
    age: 34,
    gender: "Female",
    address: "12 Allen Avenue, Ikeja, Lagos",
  };

  it("accepts complete biodata and keeps the reason optional", () => {
    const parsed = bookingInput.safeParse(base);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toMatchObject({ age: 34, gender: "Female", address: "12 Allen Avenue, Ikeja, Lagos" });
    }
    expect(bookingInput.safeParse({ ...base, reason: "Follow-up" }).success).toBe(true);
  });

  it("rejects a missing age, gender, or address", () => {
    const { age: _a, gender: _g, address: _d, ...rest } = base;
    void _a;
    void _g;
    void _d;
    expect(bookingInput.safeParse({ ...rest, gender: base.gender, address: base.address }).success).toBe(false);
    expect(bookingInput.safeParse({ ...rest, age: base.age, address: base.address }).success).toBe(false);
    expect(bookingInput.safeParse({ ...rest, age: base.age, gender: base.gender }).success).toBe(false);
  });

  it("rejects ages outside 0-120 and non-integers", () => {
    expect(bookingInput.safeParse({ ...base, age: 121 }).success).toBe(false);
    expect(bookingInput.safeParse({ ...base, age: -1 }).success).toBe(false);
    expect(bookingInput.safeParse({ ...base, age: 30.5 }).success).toBe(false);
  });

  it("rejects an unknown gender and a short address", () => {
    expect(bookingInput.safeParse({ ...base, gender: "Unknown" }).success).toBe(false);
    expect(bookingInput.safeParse({ ...base, address: "1234" }).success).toBe(false);
  });
});

describe("rescheduleBooking", () => {
  const near = () => booking({ start_at: "2026-12-03T16:00:00.000Z", end_at: "2026-12-03T16:30:00.000Z" });

  it("rejects a patient move inside 5 hours", async () => {
    mockDb({ booking: near() });
    await expect(
      rescheduleBooking({ bookingId: "b1", actor: "patient", actorUserId: USER_ID, newStartIso: FAR_SLOT }),
    ).rejects.toThrow(/5 hours/);
  });

  it("lets the doctor move the same booking inside 5 hours", async () => {
    const current = near();
    mockDb({ booking: current, updated: { ...current, start_at: wantedIso(), calendar_status: "pending" } });
    await expect(
      rescheduleBooking({ bookingId: "b1", actor: "doctor", newStartIso: FAR_SLOT }),
    ).resolves.toMatchObject({ ok: true });
  });

  it("rejects a past booking with the re-book error", async () => {
    mockDb({ booking: booking({ start_at: "2026-11-20T10:00:00.000Z", end_at: "2026-11-20T10:30:00.000Z" }) });
    await expect(rescheduleBooking({ bookingId: "b1", actor: "doctor", newStartIso: FAR_SLOT })).rejects.toThrow(
      /create a new booking/,
    );
  });

  it("rejects a cancelled booking with the re-book error", async () => {
    mockDb({ booking: booking({ status: "cancelled" }) });
    await expect(
      rescheduleBooking({ bookingId: "b1", actor: "patient", actorUserId: USER_ID, newStartIso: FAR_SLOT }),
    ).rejects.toThrow(/create a new booking/);
  });

  it("does not leak existence to another patient", async () => {
    mockDb({ booking: booking() });
    await expect(
      rescheduleBooking({ bookingId: "b1", actor: "patient", actorUserId: OTHER_ID, newStartIso: FAR_SLOT }),
    ).rejects.toThrow(/not found/);
  });

  it("reports not found for an unknown booking", async () => {
    mockDb({ booking: null });
    await expect(
      rescheduleBooking({ bookingId: "missing", actor: "doctor", newStartIso: FAR_SLOT }),
    ).rejects.toThrow(/not found/);
  });

  it("rejects a non-confirmed booking for the patient", async () => {
    mockDb({ booking: booking({ status: "pending_payment", hold_expires_at: "2026-12-03T13:00:00.000Z" }) });
    await expect(
      rescheduleBooking({ bookingId: "b1", actor: "patient", actorUserId: USER_ID, newStartIso: FAR_SLOT }),
    ).rejects.toThrow(/confirmed/);
  });

  it("rejects an off-grid time", async () => {
    mockDb({ booking: booking() });
    await expect(
      rescheduleBooking({ bookingId: "b1", actor: "patient", actorUserId: USER_ID, newStartIso: OFF_GRID }),
    ).rejects.toThrow(/15 minutes/);
  });

  it("rejects a time another booking holds", async () => {
    mockDb({ booking: booking(), busy: [{ start_at: FAR_SLOT, end_at: "2026-12-11T10:30:00.000Z" }] });
    await expect(
      rescheduleBooking({ bookingId: "b1", actor: "patient", actorUserId: USER_ID, newStartIso: FAR_SLOT }),
    ).rejects.toThrow(/just been taken/);
  });

  it("moves the booking, flags the calendar pending, resets reminders, and notifies sync", async () => {
    const current = booking({ reminders_sent: { "24": "2026-11-01T10:00:00.000Z" } });
    const hooks = sync();
    const { bookingsQ } = mockDb({
      booking: current,
      updated: { ...current, start_at: wantedIso(), end_at: "2026-12-11T10:30:00.000Z", calendar_status: "pending" },
    });
    const result = await rescheduleBooking({
      bookingId: "b1",
      actor: "patient",
      actorUserId: USER_ID,
      newStartIso: FAR_SLOT,
      sync: hooks,
    });
    expect(result).toMatchObject({ ok: true });
    expect(bookingsQ.update).toHaveBeenCalledWith(
      expect.objectContaining({ start_at: wantedIso(), calendar_status: "pending", reminders_sent: {} }),
    );
    expect(bookingsQ.neq).toHaveBeenCalledWith("id", "b1");
    expect(hooks.onRescheduled).toHaveBeenCalledTimes(1);
  });

  it("still succeeds when the calendar hook throws", async () => {
    const current = booking();
    mockDb({ booking: current, updated: { ...current, start_at: wantedIso(), reminders_sent: {} } });
    const hooks = sync();
    hooks.onRescheduled.mockRejectedValueOnce(new Error("calendar down"));
    await expect(
      rescheduleBooking({ bookingId: "b1", actor: "patient", actorUserId: USER_ID, newStartIso: FAR_SLOT, sync: hooks }),
    ).resolves.toMatchObject({ ok: true });
  });

  it("links patient self-serve to a verified account claim (awaiting_verification is legacy)", async () => {
    // Gateway-only: new bookings never land in awaiting_verification, but a
    // legacy transfer row stays movable/cancellable by the doctor, not the
    // patient — the 5h/24h self-serve rules apply to confirmed bookings only.
    mockDb({ booking: booking({ status: "awaiting_verification" }) });
    await expect(
      rescheduleBooking({ bookingId: "b1", actor: "patient", actorUserId: USER_ID, newStartIso: FAR_SLOT }),
    ).rejects.toThrow(/confirmed/);
    mockDb({ booking: booking({ status: "awaiting_verification" }) });
    await expect(cancelBooking({ bookingId: "b1", actor: "patient", actorUserId: USER_ID })).rejects.toThrow(
      /Pending holds expire/,
    );
    const current = booking({ status: "awaiting_verification" });
    mockDb({ booking: current, updated: { ...current, status: "cancelled", cancelled_by: "doctor" } });
    await expect(cancelBooking({ bookingId: "b1", actor: "doctor" })).resolves.toEqual({
      ok: true,
      refundMinor: expect.any(Number),
    });
  });
});

describe("cancelBooking", () => {
  const inside24h = () =>
    booking({ amount_minor: 10000, start_at: "2026-12-03T14:00:00.000Z", end_at: "2026-12-03T14:30:00.000Z" });

  it("refunds the patient 80% inside 24 hours", async () => {
    const { bookingsQ } = mockDb({ booking: inside24h() });
    const result = await cancelBooking({ bookingId: "b1", actor: "patient", actorUserId: USER_ID });
    expect(result).toEqual({ ok: true, refundMinor: 8000 });
    expect(bookingsQ.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "cancelled",
        cancelled_by: "patient",
        refund_amount_minor: 8000,
        refund_status: "none",
        hold_expires_at: null,
      }),
    );
  });

  it("refunds the doctor's cancellation in full", async () => {
    const { bookingsQ } = mockDb({ booking: inside24h() });
    const result = await cancelBooking({ bookingId: "b1", actor: "doctor" });
    expect(result).toEqual({ ok: true, refundMinor: 10000 });
    expect(bookingsQ.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "cancelled", cancelled_by: "doctor", refund_amount_minor: 10000 }),
    );
  });

  it("refuses to cancel a link-pending booking for the patient", async () => {
    mockDb({ booking: booking({ status: "pending_payment", hold_expires_at: "2026-12-03T13:00:00.000Z" }) });
    await expect(cancelBooking({ bookingId: "b1", actor: "patient", actorUserId: USER_ID })).rejects.toThrow(
      /cannot be cancelled/,
    );
  });

  it("rejects a past booking for the doctor with the re-book error", async () => {
    mockDb({ booking: booking({ start_at: "2026-11-20T10:00:00.000Z", end_at: "2026-11-20T10:30:00.000Z" }) });
    await expect(cancelBooking({ bookingId: "b1", actor: "doctor" })).rejects.toThrow(/create a new booking/);
  });

  it("does not leak existence to another patient", async () => {
    mockDb({ booking: booking() });
    await expect(cancelBooking({ bookingId: "b1", actor: "patient", actorUserId: OTHER_ID })).rejects.toThrow(
      /not found/,
    );
  });

  it("still cancels when the calendar hook throws", async () => {
    const hooks = sync();
    hooks.onCancelled.mockRejectedValueOnce(new Error("calendar down"));
    mockDb({ booking: inside24h() });
    const result = await cancelBooking({ bookingId: "b1", actor: "doctor", sync: hooks });
    expect(result).toEqual({ ok: true, refundMinor: 10000 });
    expect(hooks.onCancelled).toHaveBeenCalledTimes(1);
  });
});
