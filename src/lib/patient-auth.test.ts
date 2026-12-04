import { beforeEach, describe, expect, it, vi } from "vitest";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  escapeIlikeLiteral,
  getPatientBookings,
  getPatientProfile,
  linkGuestBookingsToUser,
  partitionBookings,
  requirePatient,
  safeNextPath,
  tryClaimGuestBookingsForEmail,
  validatePatientSignup,
} from "./patient-auth";
import type { Booking } from "./types";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(() => {
    throw new Error("NEXT_REDIRECT");
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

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

/** A chainable Supabase query builder whose final await resolves `result`. */
function chain(result: { data: unknown; error: unknown }): Record<string, ReturnType<typeof vi.fn>> & {
  maybeSingle: ReturnType<typeof vi.fn>;
  single: ReturnType<typeof vi.fn>;
  then: (resolve: (value: unknown) => unknown) => Promise<unknown>;
} {
  const q = {} as Record<string, ReturnType<typeof vi.fn>>;
  for (const method of ["select", "update", "upsert", "eq", "ilike", "is", "order", "limit"]) {
    q[method] = vi.fn().mockReturnValue(q);
  }
  q.maybeSingle = vi.fn().mockResolvedValue(result);
  q.single = vi.fn().mockResolvedValue(result);
  (q as Record<string, unknown>).then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return q as Record<string, ReturnType<typeof vi.fn>> & {
    maybeSingle: ReturnType<typeof vi.fn>;
    single: ReturnType<typeof vi.fn>;
    then: (resolve: (value: unknown) => unknown) => Promise<unknown>;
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
    expect(safeNextPath("", "/account")).toBe("/account");
    expect(safeNextPath(null, "/book")).toBe("/book");
  });
});

describe("requirePatient", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("redirects signed-out visitors to signup with the account as next", async () => {
    vi.mocked(createClient).mockResolvedValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null } }) },
    } as unknown as Awaited<ReturnType<typeof createClient>>);

    await expect(requirePatient()).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith("/signup?next=%2Faccount");
  });

  it("carries a custom next path through the redirect", async () => {
    vi.mocked(createClient).mockResolvedValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null } }) },
    } as unknown as Awaited<ReturnType<typeof createClient>>);

    await expect(requirePatient("/account/bookings/b1")).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith("/signup?next=%2Faccount%2Fbookings%2Fb1");
  });

  it("returns the session client and user when signed in", async () => {
    const user = { id: USER_ID, email: "patient@example.com" };
    const supabase = {
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user } }) },
    };
    vi.mocked(createClient).mockResolvedValue(supabase as unknown as Awaited<ReturnType<typeof createClient>>);

    await expect(requirePatient()).resolves.toEqual({ supabase, user });
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe("getPatientProfile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the profile row for the account", async () => {
    const profile = { user_id: USER_ID, full_name: "Ada Patient", email: "patient@example.com" };
    const from = vi.fn().mockReturnValue(chain({ data: profile, error: null }));
    vi.mocked(createAdminClient).mockReturnValue({ from } as unknown as ReturnType<typeof createAdminClient>);

    await expect(getPatientProfile(USER_ID)).resolves.toEqual(profile);
    expect(from).toHaveBeenCalledWith("patient_profiles");
  });

  it("returns null when the account has no profile yet", async () => {
    const from = vi.fn().mockReturnValue(chain({ data: null, error: null }));
    vi.mocked(createAdminClient).mockReturnValue({ from } as unknown as ReturnType<typeof createAdminClient>);

    await expect(getPatientProfile(USER_ID)).resolves.toBeNull();
  });
});

describe("linkGuestBookingsToUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function mockAdmin(confirmed: boolean, updated: { id: string }[], email = "Patient@Example.com") {
    const getUserById = vi.fn().mockResolvedValue({
      data: { user: { id: USER_ID, email, email_confirmed_at: confirmed ? "2026-11-01T10:00:00.000Z" : null } },
      error: null,
    });
    const builder = chain({ data: updated, error: null });
    const from = vi.fn().mockReturnValue(builder);
    vi.mocked(createAdminClient).mockReturnValue({
      auth: { admin: { getUserById } },
      from,
    } as unknown as ReturnType<typeof createAdminClient>);
    return { getUserById, builder, from };
  }

  it("links nothing when the email is not verified", async () => {
    const { builder } = mockAdmin(false, [{ id: "b1" }]);

    await expect(linkGuestBookingsToUser({ email: "patient@example.com", userId: USER_ID })).resolves.toBe(0);
    expect(builder.update).not.toHaveBeenCalled();
  });

  it("links guest bookings by case-insensitive email only after verification", async () => {
    const { builder, from } = mockAdmin(true, [{ id: "b1" }, { id: "b2" }]);

    await expect(linkGuestBookingsToUser({ email: "  PATIENT@Example.com ", userId: USER_ID })).resolves.toBe(2);

    expect(from).toHaveBeenCalledWith("bookings");
    expect(builder.update).toHaveBeenCalledWith({ user_id: USER_ID });
    // Case-insensitive on the column side, so mixed-case stored emails match.
    expect(builder.ilike).toHaveBeenCalledWith("patient_email", "patient@example.com");
    expect(builder.eq).not.toHaveBeenCalledWith("patient_email", expect.anything());
    expect(builder.is).toHaveBeenCalledWith("user_id", null);
  });

  it("escapes LIKE wildcards in the claim email", async () => {
    const { builder } = mockAdmin(true, [{ id: "b1" }], "john_doe%*@example.com");

    await expect(linkGuestBookingsToUser({ email: "john_doe%*@example.com", userId: USER_ID })).resolves.toBe(1);
    expect(builder.ilike).toHaveBeenCalledWith("patient_email", "john\\_doe\\%\\*@example.com");
  });

  it("does not claim an address different from the account's verified email", async () => {
    const { builder } = mockAdmin(true, [{ id: "b1" }]);
    await expect(linkGuestBookingsToUser({ email: "other@example.com", userId: USER_ID })).resolves.toBe(0);
    expect(builder.update).not.toHaveBeenCalled();
  });

  it("never throws: an update failure resolves to 0", async () => {
    const getUserById = vi.fn().mockResolvedValue({
      data: { user: { id: USER_ID, email: "patient@example.com", email_confirmed_at: "2026-11-01T10:00:00.000Z" } },
      error: null,
    });
    const builder = chain({ data: null, error: { message: "boom" } });
    vi.mocked(createAdminClient).mockReturnValue({
      auth: { admin: { getUserById } },
      from: vi.fn().mockReturnValue(builder),
    } as unknown as ReturnType<typeof createAdminClient>);

    await expect(linkGuestBookingsToUser({ email: "patient@example.com", userId: USER_ID })).resolves.toBe(0);
  });

  it("links nothing when the account does not exist", async () => {
    const builder = chain({ data: [], error: null });
    vi.mocked(createAdminClient).mockReturnValue({
      auth: { admin: { getUserById: vi.fn().mockResolvedValue({ data: { user: null }, error: null }) } },
      from: vi.fn().mockReturnValue(builder),
    } as unknown as ReturnType<typeof createAdminClient>);

    await expect(linkGuestBookingsToUser({ email: "patient@example.com", userId: USER_ID })).resolves.toBe(0);
    expect(builder.update).not.toHaveBeenCalled();
  });
});

describe("tryClaimGuestBookingsForEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves the account via the admin user list and links after verification", async () => {
    const linkQuery = chain({ data: [{ id: "b1" }], error: null });
    const getUserById = vi.fn().mockResolvedValue({
      data: { user: { id: USER_ID, email: "patient@example.com", email_confirmed_at: "2026-11-01T10:00:00.000Z" } },
      error: null,
    });
    const listUsers = vi.fn().mockResolvedValue({
      data: { users: [{ id: USER_ID, email: "Patient@Example.com", email_confirmed_at: "2026-11-01T10:00:00.000Z" }] },
      error: null,
    });
    const from = vi.fn().mockReturnValue(linkQuery);
    vi.mocked(createAdminClient).mockReturnValue({
      auth: { admin: { getUserById, listUsers } },
      from,
    } as unknown as ReturnType<typeof createAdminClient>);

    await expect(tryClaimGuestBookingsForEmail("PATIENT@example.com")).resolves.toBe(1);
    expect(linkQuery.update).toHaveBeenCalledWith({ user_id: USER_ID });
  });

  it("returns 0 when no admin user matches the email", async () => {
    const linkQuery = chain({ data: [{ id: "b1" }], error: null });
    const listUsers = vi.fn().mockResolvedValue({ data: { users: [] }, error: null });
    const from = vi.fn().mockReturnValue(linkQuery);
    vi.mocked(createAdminClient).mockReturnValue({
      auth: { admin: { getUserById: vi.fn(), listUsers } },
      from,
    } as unknown as ReturnType<typeof createAdminClient>);

    await expect(tryClaimGuestBookingsForEmail("guest@example.com")).resolves.toBe(0);
    expect(linkQuery.update).not.toHaveBeenCalled();
  });

  it("returns 0 when the matched admin user is unverified", async () => {
    const linkQuery = chain({ data: [{ id: "b1" }], error: null });
    const listUsers = vi.fn().mockResolvedValue({
      data: { users: [{ id: USER_ID, email: "patient@example.com", email_confirmed_at: null }] },
      error: null,
    });
    const from = vi.fn().mockReturnValue(linkQuery);
    vi.mocked(createAdminClient).mockReturnValue({
      auth: { admin: { getUserById: vi.fn(), listUsers } },
      from,
    } as unknown as ReturnType<typeof createAdminClient>);

    await expect(tryClaimGuestBookingsForEmail("patient@example.com")).resolves.toBe(0);
    expect(linkQuery.update).not.toHaveBeenCalled();
  });

  it("never throws: a database failure resolves to 0", async () => {
    vi.mocked(createAdminClient).mockImplementation(() => {
      throw new Error("database down");
    });

    await expect(tryClaimGuestBookingsForEmail("patient@example.com")).resolves.toBe(0);
  });
});

describe("escapeIlikeLiteral", () => {
  it("passes plain emails through unchanged", () => {
    expect(escapeIlikeLiteral("patient@example.com")).toBe("patient@example.com");
  });

  it("escapes LIKE wildcards and the PostgREST wildcard", () => {
    expect(escapeIlikeLiteral("john_doe%*@example.com")).toBe("john\\_doe\\%\\*@example.com");
  });

  it("escapes a literal backslash first", () => {
    expect(escapeIlikeLiteral("a\\b@example.com")).toBe("a\\\\b@example.com");
  });
});

describe("getPatientBookings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads only the account's own bookings through the patient client", async () => {
    const rows = [booking({ id: "b1", user_id: USER_ID }), booking({ id: "b2", user_id: USER_ID })];
    const builder = chain({ data: rows, error: null });
    const patientClient = { from: vi.fn().mockReturnValue(builder) };

    await expect(getPatientBookings(patientClient as never, USER_ID)).resolves.toEqual(rows);

    expect(patientClient.from).toHaveBeenCalledWith("bookings");
    expect(builder.eq).toHaveBeenCalledWith("user_id", USER_ID);
  });

  it("returns an empty list when another account's bookings are queried", async () => {
    // RLS returns zero rows for another user's booking: the patient client
    // filters user_id = auth.uid(), so a foreign id matches nothing.
    const builder = chain({ data: [], error: null });
    const patientClient = { from: vi.fn().mockReturnValue(builder) };

    await expect(getPatientBookings(patientClient as never, OTHER_ID)).resolves.toEqual([]);

    expect(builder.eq).toHaveBeenCalledWith("user_id", OTHER_ID);
  });

  it("returns an empty list on query failure instead of throwing", async () => {
    const builder = chain({ data: null, error: { message: "boom" } });
    const patientClient = { from: vi.fn().mockReturnValue(builder) };

    await expect(getPatientBookings(patientClient as never, USER_ID)).resolves.toEqual([]);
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
