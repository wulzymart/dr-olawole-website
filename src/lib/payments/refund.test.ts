import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/secrets", () => ({ getSecret: vi.fn() }));
vi.mock("@/lib/notify/send", () => ({ notifyDoctor: vi.fn(), notifyPatient: vi.fn(), sendEmail: vi.fn() }));
vi.mock("@/lib/patient-auth", () => ({
  requirePatient: vi.fn(),
  tryClaimGuestBookingsForEmail: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/lib/geo", () => ({ getVisitorCurrency: vi.fn().mockResolvedValue("USD") }));
vi.mock("@/lib/google/calendar", () => ({
  syncAfterConfirmed: vi.fn().mockResolvedValue(undefined),
  calendarSyncHooks: { onRescheduled: vi.fn(), onCancelled: vi.fn() },
}));

import { DateTime } from "luxon";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSecret } from "@/lib/secrets";
import { notifyDoctor, notifyPatient } from "@/lib/notify/send";
import { syncAfterConfirmed } from "@/lib/google/calendar";
import { requirePatient } from "@/lib/patient-auth";
import { paystackRefund } from "./paystack";
import { flutterwaveRefund } from "./flutterwave";
import { executeRefund, settlePayment } from "../booking/core";
import { cancelAction } from "@/app/actions/booking";
import type { Booking } from "@/lib/types";

const NOW = DateTime.fromISO("2026-12-03T12:00:00.000Z").toMillis();
vi.spyOn(Date, "now").mockReturnValue(NOW);

const USER_ID = "11111111-1111-4111-8111-111111111111";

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

const SITE = { id: 1, timezone: "Africa/Lagos", doctor_name: "Dr Test" };
const PRIV = {
  id: 1,
  phone_instructions: null,
  notify: { email: true, whatsapp: false, reminder_hours: [] },
};

type Chain = Record<string, ReturnType<typeof vi.fn>> & {
  maybeSingle: ReturnType<typeof vi.fn>;
  single: ReturnType<typeof vi.fn>;
  then: (resolve: (value: unknown) => unknown) => Promise<unknown>;
};

function shape(args: { maybe?: unknown; single?: unknown; list?: unknown }): Chain {
  const q = {} as Record<string, ReturnType<typeof vi.fn>>;
  for (const method of ["select", "insert", "update", "delete", "eq", "neq", "in", "lt", "gt", "gte", "lte", "limit"]) {
    q[method] = vi.fn().mockReturnValue(q);
  }
  q.maybeSingle = vi.fn().mockResolvedValue({ data: args.maybe ?? null, error: null });
  q.single = vi.fn().mockResolvedValue({ data: args.single ?? null, error: null });
  const chain = q as Chain;
  (chain as unknown as Record<string, unknown>).then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({ data: args.list ?? [], error: null }).then(resolve);
  return chain;
}

function mockDb(opts: { booking?: Booking | null; updated?: unknown }) {
  const bookingsQ = shape({ maybe: opts.booking ?? null, single: opts.updated ?? opts.booking ?? null });
  const from = vi.fn((table: string) => {
    if (table === "bookings") return bookingsQ;
    if (table === "site_settings") return shape({ maybe: SITE });
    if (table === "private_settings") return shape({ maybe: PRIV });
    return shape({});
  });
  const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
  vi.mocked(createAdminClient).mockReturnValue({ from, rpc } as unknown as ReturnType<typeof createAdminClient>);
  return { from, bookingsQ };
}

function stubFetch(handler: (url: string, init: RequestInit) => unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = vi.fn(async (url: unknown, init?: unknown) => {
    calls.push({ url: String(url), init: init as RequestInit });
    return handler(String(url), init as RequestInit);
  });
  vi.stubGlobal("fetch", fn);
  return { calls, fn };
}

const okJson = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(async () => {
    throw new Error("unexpected fetch");
  }));
  vi.mocked(getSecret).mockImplementation(async (key: string) =>
    key === "paystack_secret" || key === "flutterwave_secret" ? "sk-test-secret" : null,
  );
  vi.mocked(requirePatient).mockResolvedValue({ user: { id: USER_ID } } as never);
});

describe("paystackRefund", () => {
  it("posts transaction + minor amount with the bearer key and returns ok + providerRef", async () => {
    const { calls } = stubFetch(() => okJson({ status: true, data: { id: 42, reference: "CON-ABC123" } }));
    const r = await paystackRefund({ reference: "CON-ABC123", amountMinor: 8000 });
    expect(r).toEqual({ ok: true, providerRef: expect.any(String) });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.paystack.co/refund");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers).toMatchObject({ Authorization: "Bearer sk-test-secret" });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ transaction: "CON-ABC123", amount: 8000 });
  });

  it("returns {ok:false} when the gateway reports failure", async () => {
    stubFetch(() => okJson({ status: false, message: "Nothing to refund" }));
    await expect(paystackRefund({ reference: "CON-ABC123", amountMinor: 8000 })).resolves.toEqual({ ok: false });
  });

  it("never throws and returns {ok:false} when the network fails", async () => {
    stubFetch(() => {
      throw new Error("socket hang up");
    });
    await expect(paystackRefund({ reference: "CON-ABC123", amountMinor: 8000 })).resolves.toEqual({ ok: false });
  });

  it("returns {ok:false} without calling the network when the key is missing", async () => {
    vi.mocked(getSecret).mockResolvedValue(null);
    const { fn } = stubFetch(() => okJson({ status: true, data: {} }));
    await expect(paystackRefund({ reference: "CON-ABC123", amountMinor: 8000 })).resolves.toEqual({ ok: false });
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("flutterwaveRefund", () => {
  it("posts tx_ref + major amount with the bearer key and returns ok + providerRef", async () => {
    const { calls } = stubFetch(() => okJson({ status: "success", data: { id: 99 } }));
    const r = await flutterwaveRefund({ reference: "CON-ABC123", amountMinor: 10000 });
    expect(r).toEqual({ ok: true, providerRef: expect.any(String) });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.flutterwave.com/v3/refunds");
    expect(calls[0].init.headers).toMatchObject({ Authorization: "Bearer sk-test-secret" });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ tx_ref: "CON-ABC123", amount: 100 });
  });

  it("returns {ok:false} when the gateway reports failure", async () => {
    stubFetch(() => okJson({ status: "error", message: "Already refunded" }, 400));
    await expect(flutterwaveRefund({ reference: "CON-ABC123", amountMinor: 10000 })).resolves.toEqual({ ok: false });
  });

  it("never throws and returns {ok:false} when the network fails", async () => {
    stubFetch(() => {
      throw new Error("socket hang up");
    });
    await expect(flutterwaveRefund({ reference: "CON-ABC123", amountMinor: 10000 })).resolves.toEqual({ ok: false });
  });

  it("returns {ok:false} without calling the network when the key is missing", async () => {
    vi.mocked(getSecret).mockResolvedValue(null);
    const { fn } = stubFetch(() => okJson({ status: "success", data: {} }));
    await expect(flutterwaveRefund({ reference: "CON-ABC123", amountMinor: 10000 })).resolves.toEqual({ ok: false });
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("executeRefund", () => {
  it("refunds a paystack booking through paystack and records succeeded + refunded", async () => {
    const { calls } = stubFetch((url) => {
      expect(url).toContain("paystack");
      return okJson({ status: true, data: { id: 7 } });
    });
    const { bookingsQ } = mockDb({ booking: booking() });
    const status = await executeRefund(booking(), 8000);
    expect(status).toBe("succeeded");
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ transaction: "CON-ABC123", amount: 8000 });
    expect(bookingsQ.update).toHaveBeenCalledWith(
      expect.objectContaining({ refund_status: "succeeded", payment_status: "refunded", refund_amount_minor: 8000 }),
    );
    expect(vi.mocked(notifyDoctor)).not.toHaveBeenCalled();
  });

  it("refunds a flutterwave booking through flutterwave with the major amount", async () => {
    const { calls } = stubFetch((url) => {
      expect(url).toContain("flutterwave");
      return okJson({ status: "success", data: { id: 8 } });
    });
    mockDb({ booking: booking({ payment_method: "flutterwave" }) });
    const status = await executeRefund(booking({ payment_method: "flutterwave" }), 10000);
    expect(status).toBe("succeeded");
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ tx_ref: "CON-ABC123", amount: 100 });
  });

  it("falls back to manual and alerts the doctor when the provider refuses", async () => {
    stubFetch(() => okJson({ status: false, message: "Duplicate refund" }));
    const { bookingsQ } = mockDb({ booking: booking() });
    const status = await executeRefund(booking(), 8000);
    expect(status).toBe("manual");
    expect(bookingsQ.update).toHaveBeenCalledWith(expect.objectContaining({ refund_status: "manual", refund_amount_minor: 8000 }));
    expect(vi.mocked(notifyDoctor)).toHaveBeenCalledTimes(1);
    const [subject, body] = vi.mocked(notifyDoctor).mock.calls[0];
    expect(`${subject} ${body}`).toContain("CON-ABC123");
  });

  it("never throws: a network failure resolves to manual with a doctor alert", async () => {
    stubFetch(() => {
      throw new Error("socket hang up");
    });
    mockDb({ booking: booking() });
    await expect(executeRefund(booking(), 8000)).resolves.toBe("manual");
    expect(vi.mocked(notifyDoctor)).toHaveBeenCalledTimes(1);
  });

  it("fails validation for a bank_transfer booking without calling any provider", async () => {
    const { fn } = stubFetch(() => okJson({ status: true, data: {} }));
    const { bookingsQ } = mockDb({ booking: booking({ payment_method: "bank_transfer" }) });
    await expect(executeRefund(booking({ payment_method: "bank_transfer" }), 8000)).resolves.toBe("failed");
    expect(fn).not.toHaveBeenCalled();
    expect(bookingsQ.update).toHaveBeenCalledWith(expect.objectContaining({ refund_status: "failed" }));
  });

  it("fails validation for a zero amount or an unpaid booking", async () => {
    const { fn } = stubFetch(() => okJson({ status: true, data: {} }));
    mockDb({ booking: booking() });
    await expect(executeRefund(booking(), 0)).resolves.toBe("failed");
    await expect(executeRefund(booking({ payment_status: "unpaid" }), 8000)).resolves.toBe("failed");
    expect(fn).not.toHaveBeenCalled();
  });

  it("never logs secret material", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    stubFetch(() => {
      throw new Error("boom sk-test-secret");
    });
    mockDb({ booking: booking() });
    await executeRefund(booking(), 8000);
    const all = [...errSpy.mock.calls.flat(), ...logSpy.mock.calls.flat(), ...warnSpy.mock.calls.flat()].map(String).join("\n");
    expect(all).not.toContain("sk-test-secret");
    errSpy.mockRestore();
    logSpy.mockRestore();
    warnSpy.mockRestore();
  });
});

describe("settlePayment confirmation wiring", () => {
  const pending = () =>
    booking({ status: "pending_payment", payment_status: "unpaid", payment_reference: null, paid_at: null });

  it("verifies amount + currency, then confirms and triggers calendar create + confirmation", async () => {
    stubFetch(() => okJson({})); // no provider calls expected on this path
    const updated = { ...pending(), status: "confirmed", payment_status: "paid", payment_reference: "PSK-TX-1" };
    const { bookingsQ } = mockDb({ booking: pending(), updated });
    const r = await settlePayment({ reference: "CON-ABC123", provider: "paystack", paidAmountMinor: 10000, paidCurrency: "USD", providerReference: "PSK-TX-1" });
    expect(r).toMatchObject({ ok: true, already: false });
    expect(bookingsQ.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "confirmed", payment_status: "paid", payment_method: "paystack", payment_reference: "PSK-TX-1" }),
    );
    expect(vi.mocked(syncAfterConfirmed)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notifyPatient)).toHaveBeenCalledTimes(1);
  });

  it("keeps our reference when the provider id is missing", async () => {
    stubFetch(() => okJson({}));
    const updated = { ...pending(), status: "confirmed", payment_status: "paid" };
    const { bookingsQ } = mockDb({ booking: pending(), updated });
    const r = await settlePayment({ reference: "CON-ABC123", provider: "paystack", paidAmountMinor: 10000, paidCurrency: "USD" });
    expect(r).toMatchObject({ ok: true });
    expect(bookingsQ.update).toHaveBeenCalledWith(expect.objectContaining({ payment_reference: "CON-ABC123" }));
  });

  it("phones confirm through the calendar sync too (all-mode mirror)", async () => {
    stubFetch(() => okJson({})); // no provider calls expected on this path
    const phone = pending();
    phone.meeting_mode = "phone";
    mockDb({ booking: phone, updated: { ...phone, status: "confirmed", payment_status: "paid" } });
    const r = await settlePayment({ reference: "CON-ABC123", provider: "paystack", paidAmountMinor: 10000, paidCurrency: "USD" });
    expect(r).toMatchObject({ ok: true });
    expect(vi.mocked(syncAfterConfirmed)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notifyPatient)).toHaveBeenCalledTimes(1);
  });

  it("rejects an amount mismatch without confirming or notifying", async () => {
    const { bookingsQ } = mockDb({ booking: pending() });
    const r = await settlePayment({ reference: "CON-ABC123", provider: "paystack", paidAmountMinor: 5000, paidCurrency: "USD" });
    expect(r).toEqual({ ok: false, reason: "amount or currency mismatch" });
    expect(bookingsQ.update).toHaveBeenCalledWith(expect.objectContaining({ payment_status: "failed" }));
    expect(vi.mocked(syncAfterConfirmed)).not.toHaveBeenCalled();
    expect(vi.mocked(notifyPatient)).not.toHaveBeenCalled();
  });

  it("rejects a currency mismatch without confirming", async () => {
    mockDb({ booking: pending() });
    const r = await settlePayment({ reference: "CON-ABC123", provider: "paystack", paidAmountMinor: 10000, paidCurrency: "NGN" });
    expect(r).toEqual({ ok: false, reason: "amount or currency mismatch" });
    expect(vi.mocked(syncAfterConfirmed)).not.toHaveBeenCalled();
  });

  it("rejects bank_transfer references, leaving the row untouched", async () => {
    const transfer = pending();
    transfer.payment_method = "bank_transfer";
    const { bookingsQ } = mockDb({ booking: transfer });
    const r = await settlePayment({ reference: "CON-ABC123", provider: "paystack", paidAmountMinor: 10000, paidCurrency: "USD" });
    expect(r.ok).toBe(false);
    expect(bookingsQ.update).not.toHaveBeenCalled();
    expect(vi.mocked(syncAfterConfirmed)).not.toHaveBeenCalled();
    expect(vi.mocked(notifyPatient)).not.toHaveBeenCalled();
  });

  it("treats a double webhook delivery as already settled (no duplicate confirmation)", async () => {
    const paid = booking({ status: "confirmed", payment_status: "paid" });
    const { bookingsQ } = mockDb({ booking: paid });
    const r = await settlePayment({ reference: "CON-ABC123", provider: "paystack", paidAmountMinor: 10000, paidCurrency: "USD" });
    expect(r).toEqual({ ok: true, booking: paid, already: true });
    expect(bookingsQ.update).not.toHaveBeenCalled();
    expect(vi.mocked(syncAfterConfirmed)).not.toHaveBeenCalled();
    expect(vi.mocked(notifyPatient)).not.toHaveBeenCalled();
  });
});

describe("patient cancelAction refund wiring", () => {
  const inside24h = () =>
    booking({ start_at: "2026-12-03T14:00:00.000Z", end_at: "2026-12-03T14:30:00.000Z" });
  const cancelled = () => ({ ...inside24h(), status: "cancelled" as const, refund_status: "none" as const, refund_amount_minor: null });

  it("executes the 80% provider refund but still returns ok", async () => {
    const { calls } = stubFetch(() => okJson({ status: true, data: { id: 11 } }));
    const { bookingsQ } = mockDb({ booking: inside24h(), updated: cancelled() });
    const r = await cancelAction({ bookingId: USER_ID });
    expect(r).toEqual({ ok: true, refundMinor: 8000 });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ amount: 8000 });
    expect(bookingsQ.update).toHaveBeenCalledWith(expect.objectContaining({ refund_status: "succeeded" }));
  });

  it("never un-cancels: a provider failure still cancels and flags manual + alerts", async () => {
    stubFetch(() => okJson({ status: false, message: "Insufficient balance" }));
    const { bookingsQ } = mockDb({ booking: inside24h(), updated: cancelled() });
    const r = await cancelAction({ bookingId: USER_ID });
    expect(r).toEqual({ ok: true, refundMinor: 8000 });
    expect(bookingsQ.update).toHaveBeenCalledWith(expect.objectContaining({ status: "cancelled" }));
    expect(bookingsQ.update).toHaveBeenCalledWith(expect.objectContaining({ refund_status: "manual" }));
    // Manual fallback alert + patient-cancelled notification (Task 7 mails both sides).
    expect(vi.mocked(notifyDoctor)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(notifyPatient)).toHaveBeenCalledTimes(1);
    const cancelMail = vi.mocked(notifyPatient).mock.calls[0][2] as { subject: string };
    expect(cancelMail.subject).toContain("cancelled");
  });

  it("never calls the provider when the cancel itself is invalid", async () => {
    const { fn } = stubFetch(() => okJson({ status: true, data: {} }));
    const linkPending = inside24h();
    linkPending.status = "pending_payment";
    mockDb({ booking: linkPending });
    const r = await cancelAction({ bookingId: USER_ID });
    expect(r.ok).toBe(false);
    expect(fn).not.toHaveBeenCalled();
  });

  it("records the refund amount on the row and never double-refunds", async () => {
    stubFetch(() => okJson({ status: true, data: { id: 12 } }));
    const { bookingsQ } = mockDb({ booking: inside24h(), updated: cancelled() });
    const r = await cancelAction({ bookingId: USER_ID });
    expect(r).toEqual({ ok: true, refundMinor: 8000 });
    expect(bookingsQ.update).toHaveBeenCalledWith(
      expect.objectContaining({ refund_status: "succeeded", refund_amount_minor: 8000 }),
    );
    // A second executeRefund after a succeeded refund resolves without a new provider call.
    const { fn } = stubFetch(() => okJson({ status: true, data: {} }));
    const refunded = { ...cancelled(), refund_status: "succeeded" as const, refund_amount_minor: 8000 };
    mockDb({ booking: refunded });
    const again = await executeRefund(refunded, 8000);
    expect(again).toBe("succeeded");
    expect(fn).not.toHaveBeenCalled();
  });
});
