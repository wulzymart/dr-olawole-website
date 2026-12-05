import { describe, expect, it, vi } from "vitest";
import { partitionBookings, safeNextPath, validatePatientSignup } from "./patient-auth";
import type { Booking } from "./types";

vi.mock("server-only", () => ({}));

function booking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: "b1",
    reference: "CON-ABC123",
    access_token: "token",
    service_id: "svc-1",
    service_name: "Consultation",
    duration_minutes: 30,
    amount_minor: 250000,
    currency: "NGN",
    patient_name: "Ada Patient",
    patient_email: "patient@example.com",
    patient_phone: "+2348000000000",
    patient_whatsapp: null,
    patient_age: 34,
    patient_gender: "Female",
    patient_address: "Lagos",
    reason: null,
    meeting_mode: "meet",
    patient_timezone: null,
    user_id: null,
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
    calendar_status: "none",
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

describe("validatePatientSignup", () => {
  it("accepts a valid email and password", () => {
    expect(validatePatientSignup("patient@example.com", "password123")).toEqual({
      ok: true,
      email: "patient@example.com",
      password: "password123",
    });
  });

  it("normalises the email before validating", () => {
    expect(validatePatientSignup("  PATIENT@Example.COM ", "password123")).toEqual({
      ok: true,
      email: "patient@example.com",
      password: "password123",
    });
  });

  it("rejects an invalid email", () => {
    expect(validatePatientSignup("not-an-email", "password123")).toEqual({
      ok: false,
      message: "Enter a valid email address.",
    });
  });

  it("rejects a password shorter than 8 characters", () => {
    expect(validatePatientSignup("patient@example.com", "short7")).toEqual({
      ok: false,
      message: "Use at least 8 characters for your password.",
    });
  });

  it("accepts a password of exactly 8 characters", () => {
    expect(validatePatientSignup("patient@example.com", "12345678")).toEqual({
      ok: true,
      email: "patient@example.com",
      password: "12345678",
    });
  });
});

describe("safeNextPath", () => {
  it("keeps account paths", () => {
    expect(safeNextPath("/account", "/account")).toBe("/account");
    expect(safeNextPath("/account/bookings/abc", "/account")).toBe("/account/bookings/abc");
  });

  it("falls back for external, protocol-relative, and empty destinations", () => {
    expect(safeNextPath("https://evil.example", "/account")).toBe("/account");
    expect(safeNextPath("//evil.example/account", "/account")).toBe("/account");
    expect(safeNextPath("/\\other.example", "/account")).toBe("/account");
    expect(safeNextPath("/\t/other.example", "/account")).toBe("/account");
    expect(safeNextPath("", "/account")).toBe("/account");
    expect(safeNextPath(null, "/book")).toBe("/book");
  });
});

describe("partitionBookings", () => {
  const now = "2026-12-03T12:00:00.000Z";

  it("splits upcoming from past and sorts each side", () => {
    const later = booking({ id: "later", start_at: "2026-12-10T10:00:00.000Z" });
    const sooner = booking({ id: "sooner", start_at: "2026-12-04T10:00:00.000Z" });
    const past = booking({ id: "past", start_at: "2026-12-01T10:00:00.000Z" });
    const older = booking({ id: "older", start_at: "2026-11-01T10:00:00.000Z" });
    const cancelled = booking({ id: "cancelled", status: "cancelled", start_at: "2026-12-20T10:00:00.000Z" });

    const { upcoming, past: pastList } = partitionBookings([later, past, cancelled, older, sooner], now);

    expect(upcoming.map((b) => b.id)).toEqual(["sooner", "later"]);
    expect(pastList.map((b) => b.id)).toEqual(["cancelled", "past", "older"]);
  });
});
