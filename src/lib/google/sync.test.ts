import { describe, expect, it, vi, beforeEach } from "vitest";
import type { Booking } from "@/lib/types";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/secrets", () => ({
  getSecret: vi.fn(),
  setSecret: vi.fn(),
}));

import { createAdminClient } from "@/lib/supabase/admin";
import { getSecret } from "@/lib/secrets";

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
    start_at: "2026-12-10T10:00:00.000Z",
    end_at: "2026-12-10T10:30:00.000Z",
    status: "confirmed",
    payment_status: "paid",
    payment_method: "paystack",
    payment_reference: "CON-ABC123",
    paid_at: "2026-11-01T10:05:00.000Z",
    meeting_url: null,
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

type Chain = Record<string, ReturnType<typeof vi.fn>> & {
  maybeSingle: ReturnType<typeof vi.fn>;
  single: ReturnType<typeof vi.fn>;
  then: (resolve: (value: unknown) => unknown) => Promise<unknown>;
};

function shape(args: { maybe?: unknown; single?: unknown; list?: unknown; error?: unknown }): Chain {
  const q = {} as Record<string, ReturnType<typeof vi.fn>>;
  for (const method of ["select", "insert", "update", "delete", "eq", "neq", "in", "lt", "gt", "gte", "lte", "limit"]) {
    q[method] = vi.fn().mockReturnValue(q);
  }
  q.maybeSingle = vi.fn().mockResolvedValue({ data: args.maybe ?? null, error: args.error ?? null });
  q.single = vi.fn().mockResolvedValue({ data: args.single ?? null, error: args.error ?? null });
  const chain = q as Chain;
  (chain as unknown as Record<string, unknown>).then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({ data: args.list ?? [], error: args.error ?? null }).then(resolve);
  return chain;
}

const SITE = { id: 1, timezone: "Africa/Lagos" };
const PRIV = {
  id: 1,
  google_calendar: { connected_email: "doc@example.com", calendar_id: "primary" },
};

function mockDb(opts: {
  booking?: Booking | null;
  updated?: unknown;
  pendingList?: Booking[];
  settingsMissing?: boolean;
}) {
  const bookingsQ = shape({ maybe: opts.booking ?? null, single: opts.updated ?? opts.booking ?? null, list: opts.pendingList ?? [] });
  const siteQ = shape({ maybe: opts.settingsMissing ? null : SITE });
  const privQ = shape({ maybe: opts.settingsMissing ? null : PRIV });
  const statesQ = shape({});
  const from = vi.fn((table: string) => {
    if (table === "bookings") return bookingsQ;
    if (table === "site_settings") return siteQ;
    if (table === "private_settings") return privQ;
    if (table === "google_oauth_states") return statesQ;
    return shape({});
  });
  vi.mocked(createAdminClient).mockReturnValue({ from } as never);
  return { from, bookingsQ };
}

let fetchCalls: { url: string; init?: RequestInit }[] = [];

function mockFetchOnce(status: number, body: unknown) {
  return vi.fn().mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  fetchCalls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    fetchCalls.push({ url: String(url), init });
    const next = (globalThis as unknown as { __nextFetch?: () => Promise<Response> }).__nextFetch;
    if (next) return next();
    throw new Error(`unexpected fetch to ${url}`);
  }));
  vi.mocked(getSecret).mockImplementation(async (key: string) => {
    if (key === "google_refresh_token") return "refresh-token";
    if (key === "google_client_id") return "client-id";
    if (key === "google_client_secret") return "client-secret";
    if (key === "google_access_token") {
      return JSON.stringify({ access_token: "ya29.valid", expires_at: new Date(Date.now() + 3600_000).toISOString() });
    }
    return null;
  });
});

function setNextFetch(res: { ok: boolean; status: number; body: unknown }) {
  (globalThis as unknown as { __nextFetch?: () => Promise<Response> }).__nextFetch = async () =>
    ({ ok: res.ok, status: res.status, json: async () => res.body, text: async () => JSON.stringify(res.body) }) as Response;
}

describe("google calendar sync", () => {
  it("createConsultEvent sends sendUpdates:none with attendee + conferenceDataVersion:1 and returns meetUrl", async () => {
    const { createConsultEvent } = await import("./calendar");
    mockDb({ booking: booking() });
    setNextFetch({
      ok: true,
      status: 200,
      body: { id: "evt-1", hangoutLink: "https://meet.google.com/abc-defg-hij" },
    });
    const out = await createConsultEvent(booking());
    expect(out).toEqual({ eventId: "evt-1", meetUrl: "https://meet.google.com/abc-defg-hij" });
    const calCall = fetchCalls.find((c) => c.url.includes("calendar/v3/calendars"));
    expect(calCall).toBeDefined();
    expect(calCall!.url).toContain("sendUpdates=none");
    expect(calCall!.url).toContain("conferenceDataVersion=1");
    const body = JSON.parse(String(calCall!.init?.body));
    expect(body.attendees).toEqual([{ email: "patient@example.com" }]);
    expect(body.conferenceData.createRequest.requestId).toBe("CON-ABC123");
    expect(body.conferenceData.createRequest.conferenceSolutionKey.type).toBe("hangoutsMeet");
  });

  it("non-meet events carry call details and no conferenceData", async () => {
    const { createConsultEvent } = await import("./calendar");
    mockDb({ booking: booking({ meeting_mode: "phone" }) });
    setNextFetch({
      ok: true,
      status: 200,
      body: { id: "evt-phone" },
    });
    const out = await createConsultEvent(booking({ meeting_mode: "phone" }));
    expect(out).toEqual({ eventId: "evt-phone", meetUrl: "" });
    const calCall = fetchCalls.find((c) => c.url.includes("calendar/v3/calendars"));
    expect(calCall).toBeDefined();
    expect(calCall!.url).toContain("conferenceDataVersion=1");
    const body = JSON.parse(String(calCall!.init?.body));
    expect(body.attendees).toEqual([{ email: "patient@example.com" }]);
    expect(body.conferenceData).toBeUndefined();
    expect(String(body.description)).toContain("+2348000000000");
  });

  it("updateConsultEvent on 404 resolves (idempotent) and marks synced", async () => {
    const { updateConsultEvent } = await import("./calendar");
    mockDb({ booking: booking({ google_event_id: "evt-gone" }) });
    setNextFetch({ ok: false, status: 404, body: { error: { message: "Not Found" } } });
    await expect(updateConsultEvent(booking({ google_event_id: "evt-gone" }))).resolves.toBeUndefined();
    const patch = vi.mocked(createAdminClient)().from("bookings");
    expect(patch.update).toHaveBeenCalledWith(expect.objectContaining({ calendar_status: "synced" }));
  });

  it("deleteConsultEvent on 410 resolves (idempotent)", async () => {
    const { deleteConsultEvent } = await import("./calendar");
    mockDb({ booking: booking({ google_event_id: "evt-gone" }) });
    setNextFetch({ ok: false, status: 410, body: { error: { message: "Gone" } } });
    await expect(deleteConsultEvent(booking({ google_event_id: "evt-gone" }))).resolves.toBeUndefined();
  });

  it("processCalendarRetries retries pending rows and flips calendar_status to synced on success", async () => {
    const { processCalendarRetries } = await import("./calendar");
    const pending = booking({ id: "b-pending", calendar_status: "pending", google_event_id: null });
    const { bookingsQ } = mockDb({ booking: pending, pendingList: [pending], updated: { ...pending, calendar_status: "synced" } });
    setNextFetch({
      ok: true,
      status: 200,
      body: { id: "evt-2", hangoutLink: "https://meet.google.com/xyz-1234-abc" },
    });
    const n = await processCalendarRetries();
    expect(n).toBe(1);
    expect(bookingsQ.update).toHaveBeenCalledWith(expect.objectContaining({ calendar_status: "synced" }));
  });

  it("processCalendarRetries caps at 25 rows", async () => {
    const { processCalendarRetries } = await import("./calendar");
    const rows = Array.from({ length: 30 }, (_, i) => booking({ id: `b-${i}`, calendar_status: "pending" }));
    mockDb({ booking: rows[0], pendingList: rows, updated: rows[0] });
    setNextFetch({
      ok: true,
      status: 200,
      body: { id: "evt-x", hangoutLink: "https://meet.google.com/x" },
    });
    const n = await processCalendarRetries();
    expect(n).toBeLessThanOrEqual(25);
  });

  it("queueCalendarRetry sets calendar_status pending", async () => {
    const { queueCalendarRetry } = await import("./calendar");
    const { bookingsQ } = mockDb({ booking: booking() });
    await queueCalendarRetry("b1", "token expired");
    expect(bookingsQ.update).toHaveBeenCalledWith(expect.objectContaining({ calendar_status: "pending" }));
  });

  it("getGoogleStatus reports connection from private_settings", async () => {
    const { getGoogleStatus } = await import("./calendar");
    mockDb({});
    const s = await getGoogleStatus();
    expect(s).toEqual({ connected: true, email: "doc@example.com", calendarId: "primary" });
  });

  it("getGoogleStatus reports disconnected when no calendar or token", async () => {
    const { getGoogleStatus } = await import("./calendar");
    mockDb({});
    vi.mocked(getSecret).mockResolvedValue(null);
    const s = await getGoogleStatus();
    expect(s.connected).toBe(false);
  });

  it("tokens are never logged: no secret material in console output", async () => {
    const { createConsultEvent } = await import("./calendar");
    mockDb({ booking: booking() });
    setNextFetch({
      ok: true,
      status: 200,
      body: { id: "evt-1", hangoutLink: "https://meet.google.com/abc" },
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await createConsultEvent(booking());
    const all = [...errSpy.mock.calls.flat(), ...logSpy.mock.calls.flat()].map(String).join("\n");
    expect(all).not.toContain("refresh-token");
    expect(all).not.toContain("ya29.valid");
    errSpy.mockRestore();
    logSpy.mockRestore();
  });

  it("mock fetch helper is wired (sanity)", async () => {
    expect(mockFetchOnce).toBeDefined();
    const fn = mockFetchOnce(200, { id: "x" });
    const res = await fn("https://example.com");
    expect(res.ok).toBe(true);
  });
});
