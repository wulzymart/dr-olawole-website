import { beforeEach, describe, expect, it, vi } from "vitest";
import { DateTime } from "luxon";
import { createAdminClient } from "@/lib/supabase/admin";
import { notifyPatient } from "@/lib/notify/send";
import { processCalendarRetries } from "@/lib/google/calendar";
import { GET } from "@/app/api/cron/maintenance/route";
import { REMINDER_OFFSETS, dueReminder, markRemindersSent } from "./reminders";
import type { Booking, PrivateSettings, SiteSettings } from "@/lib/types";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/notify/send", () => ({ notifyPatient: vi.fn() }));
vi.mock("@/lib/google/calendar", () => ({ processCalendarRetries: vi.fn() }));

const SITE = { timezone: "Africa/Lagos", doctor_name: "Dr Test", short_name: "Dr Test" } as SiteSettings;
// Legacy custom value on purpose: the cron must follow REMINDER_OFFSETS, not this.
const PRIV = {
  phone_instructions: null,
  default_meet_url: null,
  notify: { email: true, whatsapp: false, reminder_hours: [48] },
} as unknown as PrivateSettings;

function booking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: "b1",
    reference: "CON-REM1",
    access_token: "tok-rem1",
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
    start_at: DateTime.now().plus({ hours: 20 }).toISO()!,
    end_at: DateTime.now().plus({ hours: 20, minutes: 30 }).toISO()!,
    status: "confirmed",
    payment_status: "paid",
    payment_method: "paystack",
    payment_reference: "CON-REM1",
    paid_at: "2026-11-01T10:05:00.000Z",
    meeting_url: "https://meet.example/rem1",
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

function chain(result: { data: unknown; error?: unknown }) {
  const q: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const m of ["select", "insert", "update", "delete", "eq", "neq", "in", "lt", "gt", "gte", "lte", "limit"]) {
    q[m] = vi.fn().mockReturnValue(q);
  }
  (q as Record<string, unknown>).then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(result).then(resolve);
  return q;
}

function mockCronDb(bookings: Booking[]) {
  const siteQ = chain({ data: null }) as Record<string, ReturnType<typeof vi.fn>>;
  siteQ.maybeSingle = vi.fn().mockResolvedValue({ data: SITE, error: null });
  const privQ = chain({ data: null }) as Record<string, ReturnType<typeof vi.fn>>;
  privQ.maybeSingle = vi.fn().mockResolvedValue({ data: PRIV, error: null });
  const bookingsQ = chain({ data: bookings, error: null });
  const from = vi.fn((table: string) => {
    if (table === "bookings") return bookingsQ;
    if (table === "site_settings") return siteQ;
    return privQ;
  });
  const rpc = vi.fn().mockResolvedValue({ data: 2, error: null });
  vi.mocked(createAdminClient).mockReturnValue({ from, rpc } as unknown as ReturnType<typeof createAdminClient>);
  return { from, rpc, bookingsQ };
}

function authed(url = "http://localhost/api/cron/maintenance") {
  return new Request(url, { headers: { authorization: "Bearer s3cret" } });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", "s3cret");
  vi.mocked(processCalendarRetries).mockResolvedValue(0);
});

describe("REMINDER_OFFSETS", () => {
  it("is fixed at 24h, 1h and 2 minutes", () => {
    expect(REMINDER_OFFSETS).toEqual([24, 1, 1 / 30]);
  });
});

describe("dueReminder", () => {
  it("fires the 24h reminder when a day out", () => {
    expect(dueReminder(20, {})).toBe(24);
  });

  it("fires each offset exactly once", () => {
    const sent = markRemindersSent({}, 24, 20, DateTime.now().toISO()!);
    expect(dueReminder(20, sent)).toBeUndefined();
  });

  it("skips already-passed coarser windows for a late-confirmed booking", () => {
    // 30 minutes out: the 24h window already passed, so the 1h one is due
    // and the 24h mark is recorded so it can never fire late.
    expect(dueReminder(0.5, {})).toBe(1);
    const sent = markRemindersSent({}, 1, 0.5, DateTime.now().toISO()!);
    expect(sent).toHaveProperty("24");
    expect(sent).toHaveProperty("1");
    expect(sent).not.toHaveProperty(String(1 / 30));
    expect(dueReminder(0.5, sent)).toBeUndefined();
  });

  it("fires the 2-minute reminder inside the last minutes", () => {
    const sent = { "24": "t", "1": "t" };
    expect(dueReminder(0.02, sent)).toBe(1 / 30);
    const after = markRemindersSent(sent, 1 / 30, 0.02, DateTime.now().toISO()!);
    expect(dueReminder(0.02, after)).toBeUndefined();
  });

  it("never fires for a past appointment", () => {
    expect(dueReminder(-1, {})).toBeUndefined();
  });
});

describe("cron maintenance route", () => {
  it("rejects without a Bearer CRON_SECRET", async () => {
    const res = await GET(new Request("http://localhost/api/cron/maintenance"));
    expect(res.status).toBe(401);
    expect(vi.mocked(notifyPatient)).not.toHaveBeenCalled();
  });

  it("rejects a wrong secret", async () => {
    const res = await GET(new Request("http://localhost/api/cron/maintenance", { headers: { authorization: "Bearer wrong" } }));
    expect(res.status).toBe(401);
  });

  it("sends each due reminder once and retries the calendar queue", async () => {
    const { bookingsQ } = mockCronDb([booking()]);
    const res = await GET(authed());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ expired: 2, remindersSent: 1 });
    expect(vi.mocked(notifyPatient)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(processCalendarRetries)).toHaveBeenCalledTimes(1);
    // Fixed 24h offset wins over the legacy custom DB value: the mark lands on "24".
    const marks = vi.mocked(bookingsQ.update).mock.calls[0][0] as { reminders_sent: Record<string, string> };
    expect(Object.keys(marks.reminders_sent)).toContain("24");
    expect(Object.keys(marks.reminders_sent)).not.toContain("48");
    const msg = vi.mocked(notifyPatient).mock.calls[0][2] as { subject: string };
    expect(msg.subject).toContain("tomorrow");
  });

  it("does not resend a reminder that already fired", async () => {
    mockCronDb([booking({ reminders_sent: { "24": DateTime.now().toISO()! } })]);
    const res = await GET(authed());
    expect(await res.json()).toMatchObject({ remindersSent: 0 });
    expect(vi.mocked(notifyPatient)).not.toHaveBeenCalled();
    expect(vi.mocked(processCalendarRetries)).toHaveBeenCalledTimes(1);
  });

  it("late-confirmed booking fires the 1h reminder and skips the passed 24h one", async () => {
    const soon = booking({
      start_at: DateTime.now().plus({ minutes: 30 }).toISO()!,
      end_at: DateTime.now().plus({ minutes: 60 }).toISO()!,
    });
    const { bookingsQ } = mockCronDb([soon]);
    const res = await GET(authed());
    expect(await res.json()).toMatchObject({ remindersSent: 1 });
    const msg = vi.mocked(notifyPatient).mock.calls[0][2] as { subject: string };
    expect(msg.subject).toContain("1 hour");
    const marks = vi.mocked(bookingsQ.update).mock.calls[0][0] as { reminders_sent: Record<string, string> };
    expect(Object.keys(marks.reminders_sent)).toContain("24");
    expect(Object.keys(marks.reminders_sent)).toContain("1");
  });
});
