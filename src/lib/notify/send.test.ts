import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DateTime } from "luxon";
import { getSecret } from "../secrets";
import { notifyPatient, sendAuthEmail, sendEmail } from "./send";
import { cancellationMessage, confirmationMessage, rescheduleMessage } from "./templates";
import type { Booking, PrivateSettings, SiteSettings } from "../types";

vi.mock("server-only", () => ({}));
vi.mock("../secrets", () => ({ getSecret: vi.fn() }));

const fetchMock = vi.fn<typeof fetch>();

describe("Resend delivery", () => {
  beforeEach(() => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Dr Olawole <hello@example.com>");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    vi.mocked(getSecret).mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sends authentication email with environment credentials", async () => {
    await expect(sendAuthEmail("admin@example.com", "Reset password", "<p>Reset</p>", "Reset")).resolves.toEqual({ ok: true });

    expect(getSecret).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith("https://api.resend.com/emails", expect.objectContaining({
      method: "POST",
      headers: { Authorization: "Bearer re_test", "Content-Type": "application/json" },
      body: expect.stringContaining('"to":["admin@example.com"]'),
    }));
  });

  it.each(["RESEND_API_KEY", "EMAIL_FROM"])("does not send when %s is missing", async (name) => {
    vi.stubEnv(name, "");

    await expect(sendAuthEmail("admin@example.com", "Reset password", "<p>Reset</p>", "Reset")).resolves.toEqual({
      ok: false,
      reason: "Email is not configured.",
    });
    expect(getSecret).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a typed failure for provider errors", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));

    await expect(sendAuthEmail("admin@example.com", "Reset password", "<p>Reset</p>", "Reset")).resolves.toEqual({
      ok: false,
      reason: "Email provider replied 503.",
    });
  });

  it("returns a typed failure for network errors", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network unavailable"));

    await expect(sendAuthEmail("admin@example.com", "Reset password", "<p>Reset</p>", "Reset")).resolves.toEqual({
      ok: false,
      reason: "Email provider could not be reached.",
    });
  });

  it("keeps dashboard secrets and provider-status errors for booking email", async () => {
    vi.mocked(getSecret).mockImplementation(async (key) =>
      key === "resend_api_key" ? "re_dashboard" : "Dashboard <dashboard@example.com>",
    );
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }));

    await expect(sendEmail("patient@example.com", "Booking", "<p>Booked</p>", "Booked")).resolves.toEqual({
      ok: false,
      reason: "Email provider replied 429.",
    });
    expect(getSecret).toHaveBeenCalledWith("resend_api_key");
    expect(getSecret).toHaveBeenCalledWith("email_from");
    expect(fetchMock).toHaveBeenCalledWith("https://api.resend.com/emails", expect.objectContaining({
      headers: { Authorization: "Bearer re_dashboard", "Content-Type": "application/json" },
    }));
  });

  it("sends a calendar invite as a base64 attachment", async () => {
    vi.mocked(getSecret).mockImplementation(async (key) =>
      key === "resend_api_key" ? "re_test" : "Dr Olawole <hello@example.com>",
    );
    const ics = "BEGIN:VCALENDAR\r\nEND:VCALENDAR";
    await sendEmail("patient@example.com", "Confirmed", "<p>Booked</p>", "Booked", {
      attachments: [{ filename: "CON-ABC123.ics", content: ics }],
    });
    expect(fetchMock).toHaveBeenCalledWith("https://api.resend.com/emails", expect.objectContaining({
      body: expect.stringContaining(
        `"attachments":[{"filename":"CON-ABC123.ics","content":"${Buffer.from(ics, "utf8").toString("base64")}"}]`,
      ),
    }));
  });

  it("never throws: a secrets failure resolves a typed failure instead", async () => {
    vi.mocked(getSecret).mockRejectedValue(new Error("SETTINGS_ENCRYPTION_KEY is not set."));
    await expect(sendEmail("patient@example.com", "Booking", "<p>Booked</p>", "Booked")).resolves.toEqual({
      ok: false,
      reason: "Email is not configured.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

const SITE = { doctor_name: "Dr Test", short_name: "Dr Test", timezone: "Africa/Lagos" } as SiteSettings;
const PRIV = { notify: { email: true, whatsapp: false, reminder_hours: [24, 1] } } as PrivateSettings;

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
    user_id: null,
    consent_at: "2026-11-01T10:00:00.000Z",
    start_at: DateTime.fromISO("2026-12-10T10:00:00", { zone: "Africa/Lagos" }).toUTC().toISO()!,
    end_at: DateTime.fromISO("2026-12-10T10:30:00", { zone: "Africa/Lagos" }).toUTC().toISO()!,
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

describe("calendar-invite emails", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(getSecret).mockImplementation(async (key) =>
      key === "resend_api_key" ? "re_test" : "Dr Olawole <hello@example.com>",
    );
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("notifyPatient attaches msg.ics with the caller's filename", async () => {
    const msg = confirmationMessage(booking(), SITE, "https://meet.example/abc", null);
    await notifyPatient(
      PRIV,
      { email: "patient@example.com", whatsapp: null, phone: "+2348000000000" },
      { ...msg, ics: { filename: "CON-ABC123.ics", content: msg.ics } },
    );
    expect(fetchMock).toHaveBeenCalledWith("https://api.resend.com/emails", expect.objectContaining({
      body: expect.stringContaining('"filename":"CON-ABC123.ics"'),
    }));
    const call = fetchMock.mock.calls[0];
    expect(call).toBeDefined();
    const body = JSON.parse(String(call?.[1]?.body));
    expect(body.attachments).toHaveLength(1);
    expect(Buffer.from(body.attachments[0].content, "base64").toString("utf8")).toContain("BEGIN:VCALENDAR");
  });

  it("confirmation carries join link, booking link and a Google Calendar link, never Google-invite copy", () => {
    const msg = confirmationMessage(booking(), SITE, "https://meet.example/abc", null);
    expect(msg.ics).toContain("BEGIN:VCALENDAR");
    expect(msg.ics).toContain("UID:CON-ABC123@consultation");
    expect(`${msg.subject} ${msg.html} ${msg.text}`).not.toMatch(/you('|’ll| will) (also |get|receive).*invit/i);
    expect(`${msg.subject} ${msg.html} ${msg.text}`).not.toMatch(/separate .*calendar invit/i);
    expect(msg.html).toContain("https://meet.example/abc");
    expect(msg.html).toContain("/booking/CON-ABC123?t=token");
    expect(msg.html).toContain("/booking/CON-ABC123/calendar.ics?t=token");
    expect(msg.text).toContain("/booking/CON-ABC123/calendar.ics?t=token");
    expect(msg.html).toContain("calendar.google.com/calendar/render");
    expect(msg.text).toContain("/booking/CON-ABC123?t=token");
  });

  it("reschedule and cancellation wrappers each return subject, html, text and ics", () => {
    const moved = rescheduleMessage(booking(), SITE, "https://meet.example/abc", null);
    expect(moved.subject).toContain("CON-ABC123");
    expect(moved.ics).toContain("UID:CON-ABC123@consultation");
    expect(moved.html).toContain("https://meet.example/abc");

    const cancelled = cancellationMessage(booking(), SITE, { refundMinor: 8000 });
    expect(cancelled.subject).toContain("CON-ABC123");
    expect(cancelled.ics).toContain("BEGIN:VCALENDAR");
    expect(`${cancelled.html} ${cancelled.text}`).toContain("80");
  });
});
