import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { getRecoveryAccess } from "./access";
import { createClient } from "@/lib/supabase/server";
import { ensureDefaultAdmin } from "@/lib/auth-bootstrap";
import { RECOVERY_GRANT_COOKIE, verifyRecoveryGrant } from "@/lib/recovery-grant";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth-bootstrap", () => ({ ensureDefaultAdmin: vi.fn() }));
vi.mock("@/lib/recovery-grant", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/recovery-grant")>();
  return { ...actual, verifyRecoveryGrant: vi.fn() };
});

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const TOKEN = "grant-token";

function user(id = ADMIN_ID) {
  return { id, email: "admin@example.com" };
}

function mockSupabase(current: ReturnType<typeof user> | null = user()) {
  const supabase = {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: current }, error: null }) },
    rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
  };
  vi.mocked(createClient).mockResolvedValue(supabase as unknown as Awaited<ReturnType<typeof createClient>>);
  return supabase;
}

function mockCookie(value: string | undefined) {
  vi.mocked(cookies).mockResolvedValue({
    get: vi.fn((name: string) => (name === RECOVERY_GRANT_COOKIE && value ? { name, value } : undefined)),
  } as unknown as Awaited<ReturnType<typeof cookies>>);
}

describe("getRecoveryAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ensureDefaultAdmin).mockResolvedValue({ ok: true, userId: ADMIN_ID, email: "admin@example.com" });
    vi.mocked(verifyRecoveryGrant).mockResolvedValue(true);
    mockCookie(TOKEN);
  });

  it("rejects a missing session", async () => {
    const supabase = mockSupabase(null);

    await expect(getRecoveryAccess()).resolves.toBeNull();
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(ensureDefaultAdmin).not.toHaveBeenCalled();
  });

  it("rejects a non-administrator", async () => {
    const supabase = mockSupabase();
    supabase.rpc.mockResolvedValue({ data: false, error: null });

    await expect(getRecoveryAccess()).resolves.toBeNull();
    expect(verifyRecoveryGrant).not.toHaveBeenCalled();
  });

  it("rejects a user who is not the initialized administrator", async () => {
    mockSupabase(user(OTHER_ID));
    vi.mocked(ensureDefaultAdmin).mockResolvedValue({ ok: true, userId: ADMIN_ID, email: "admin@example.com" });

    await expect(getRecoveryAccess()).resolves.toBeNull();
    expect(verifyRecoveryGrant).not.toHaveBeenCalled();
  });

  it("rejects when bootstrap is unavailable", async () => {
    mockSupabase();
    vi.mocked(ensureDefaultAdmin).mockResolvedValue({ ok: false, reason: "database-error" });

    await expect(getRecoveryAccess()).resolves.toBeNull();
    expect(verifyRecoveryGrant).not.toHaveBeenCalled();
  });

  it("rejects a missing grant cookie", async () => {
    mockSupabase();
    mockCookie(undefined);

    await expect(getRecoveryAccess()).resolves.toBeNull();
    expect(verifyRecoveryGrant).not.toHaveBeenCalled();
  });

  it("rejects an invalid grant", async () => {
    mockSupabase();
    vi.mocked(verifyRecoveryGrant).mockResolvedValue(false);

    await expect(getRecoveryAccess()).resolves.toBeNull();
    expect(verifyRecoveryGrant).toHaveBeenCalledWith(ADMIN_ID, TOKEN);
  });

  it("returns the client, user, and token for a valid recovery session", async () => {
    const supabase = mockSupabase();

    await expect(getRecoveryAccess()).resolves.toEqual({ supabase, user: user(), grantToken: TOKEN });
    expect(verifyRecoveryGrant).toHaveBeenCalledWith(ADMIN_ID, TOKEN);
  });
});
