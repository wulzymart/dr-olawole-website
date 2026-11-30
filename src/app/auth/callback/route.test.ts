import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "./route";
import { createClient } from "@/lib/supabase/server";
import { ensureDefaultAdmin } from "@/lib/auth-bootstrap";
import {
  RECOVERY_GRANT_COOKIE,
  RECOVERY_GRANT_TTL_SECONDS,
  issueRecoveryGrant,
} from "@/lib/recovery-grant";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth-bootstrap", () => ({ ensureDefaultAdmin: vi.fn() }));
vi.mock("@/lib/recovery-grant", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/recovery-grant")>();
  return { ...actual, issueRecoveryGrant: vi.fn() };
});

const SITE = "https://site.example";
const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

function callback(query: string, origin = "https://hostile.example") {
  return new NextRequest(`${origin}/auth/callback?${query}`);
}

function location(response: Response) {
  return response.headers.get("location");
}

function mockSupabase() {
  const supabase = {
    auth: {
      verifyOtp: vi.fn(),
      signOut: vi.fn().mockResolvedValue({ error: null }),
    },
  };
  vi.mocked(createClient).mockResolvedValue(supabase as unknown as Awaited<ReturnType<typeof createClient>>);
  return supabase;
}

describe("GET /auth/callback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE);
    vi.stubEnv("NODE_ENV", "production");
    vi.mocked(ensureDefaultAdmin).mockResolvedValue({ ok: true, userId: ADMIN_ID, email: "admin@example.com" });
    vi.mocked(issueRecoveryGrant).mockResolvedValue("grant-token");
  });

  it("rejects a missing token without verifying", async () => {
    const supabase = mockSupabase();

    const response = await GET(callback("type=recovery"));

    expect(location(response)).toBe(`${SITE}/forgot-password?error=expired`);
    expect(supabase.auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("rejects a wrong verification type without verifying", async () => {
    const supabase = mockSupabase();

    const response = await GET(callback("token_hash=hash&type=magiclink"));

    expect(location(response)).toBe(`${SITE}/forgot-password?error=expired`);
    expect(supabase.auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("rejects a generic PKCE code without exchanging it", async () => {
    const supabase = mockSupabase();

    const response = await GET(callback("code=some-code"));

    expect(location(response)).toBe(`${SITE}/forgot-password?error=expired`);
    expect(supabase.auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("rejects a failed verification", async () => {
    const supabase = mockSupabase();
    supabase.auth.verifyOtp.mockResolvedValue({ data: { user: null, session: null }, error: { message: "expired" } });

    const response = await GET(callback("token_hash=hash&type=recovery"));

    expect(supabase.auth.verifyOtp).toHaveBeenCalledWith({ type: "recovery", token_hash: "hash" });
    expect(ensureDefaultAdmin).not.toHaveBeenCalled();
    expect(location(response)).toBe(`${SITE}/forgot-password?error=expired`);
  });

  it("rejects a thrown verification error without leaking it", async () => {
    const supabase = mockSupabase();
    supabase.auth.verifyOtp.mockRejectedValue(new Error("network down"));

    const response = await GET(callback("token_hash=hash&type=recovery"));

    expect(ensureDefaultAdmin).not.toHaveBeenCalled();
    expect(location(response)).toBe(`${SITE}/forgot-password?error=expired`);
  });

  it("returns an unavailable notice when bootstrap fails", async () => {
    const supabase = mockSupabase();
    supabase.auth.verifyOtp.mockResolvedValue({ data: { user: { id: ADMIN_ID } }, error: null });
    vi.mocked(ensureDefaultAdmin).mockResolvedValue({ ok: false, reason: "missing-config" });

    const response = await GET(callback("token_hash=hash&type=recovery"));

    expect(issueRecoveryGrant).not.toHaveBeenCalled();
    expect(location(response)).toBe(`${SITE}/forgot-password?error=unavailable`);
  });

  it("signs out and rejects a verified non-administrator", async () => {
    const supabase = mockSupabase();
    supabase.auth.verifyOtp.mockResolvedValue({ data: { user: { id: OTHER_ID } }, error: null });

    const response = await GET(callback("token_hash=hash&type=recovery"));

    expect(supabase.auth.signOut).toHaveBeenCalledOnce();
    expect(issueRecoveryGrant).not.toHaveBeenCalled();
    expect(location(response)).toBe(`${SITE}/login?error=not-admin`);
  });

  it("returns an unavailable notice when grant issuance fails", async () => {
    const supabase = mockSupabase();
    supabase.auth.verifyOtp.mockResolvedValue({ data: { user: { id: ADMIN_ID } }, error: null });
    vi.mocked(issueRecoveryGrant).mockRejectedValue(new Error("database down"));

    const response = await GET(callback("token_hash=hash&type=recovery"));

    expect(location(response)).toBe(`${SITE}/forgot-password?error=unavailable`);
  });

  it("issues a scoped cookie for the verified administrator and ignores the request origin", async () => {
    const supabase = mockSupabase();
    supabase.auth.verifyOtp.mockResolvedValue({ data: { user: { id: ADMIN_ID } }, error: null });

    const response = await GET(callback("token_hash=hash&type=recovery", "https://hostile.example"));

    expect(location(response)).toBe(`${SITE}/reset-password`);
    expect(supabase.auth.verifyOtp).toHaveBeenCalledWith({ type: "recovery", token_hash: "hash" });
    expect(ensureDefaultAdmin).toHaveBeenCalledOnce();
    expect(issueRecoveryGrant).toHaveBeenCalledWith(ADMIN_ID);

    const cookie = response.cookies.get(RECOVERY_GRANT_COOKIE);
    expect(cookie?.value).toBe("grant-token");
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("lax");
    expect(cookie?.path).toBe("/reset-password");
    expect(cookie?.maxAge).toBe(RECOVERY_GRANT_TTL_SECONDS);
    expect(cookie?.secure).toBe(true);
  });
});
