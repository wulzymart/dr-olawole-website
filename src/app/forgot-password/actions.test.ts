import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureDefaultAdmin } from "@/lib/auth-bootstrap";
import { sendAuthEmail } from "@/lib/notify/send";
import { claimPasswordResetRequest } from "@/lib/password-reset-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendPasswordReset, type ForgotPasswordState } from "./actions";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth-bootstrap", () => ({ ensureDefaultAdmin: vi.fn() }));
vi.mock("@/lib/notify/send", () => ({ sendAuthEmail: vi.fn() }));
vi.mock("@/lib/password-reset-limit", () => ({ claimPasswordResetRequest: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const generic =
  "If that is the administrator address, a password-reset link is on its way. Check your inbox.";
const adminEmail = "admin@example.com";
const initial: ForgotPasswordState = { ok: false, message: "" };
const generateLink = vi.fn();
let consoleError: ReturnType<typeof vi.spyOn>;

function form(email: string) {
  const data = new FormData();
  data.set("email", email);
  return data;
}

function recoveryLink(token = "abc123") {
  return {
    data: {
      properties: {
        action_link: "https://supabase.example/auth/v1/verify",
        email_otp: "123456",
        hashed_token: token,
        redirect_to: "https://site.example/auth/callback",
        verification_type: "recovery",
      },
      user: { id: "11111111-1111-4111-8111-111111111111", email: adminEmail },
    },
    error: null,
  };
}

describe("sendPasswordReset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://site.example");
    vi.mocked(ensureDefaultAdmin).mockResolvedValue({
      ok: true,
      userId: "11111111-1111-4111-8111-111111111111",
      email: adminEmail,
    });
    vi.mocked(sendAuthEmail).mockResolvedValue({ ok: true });
    vi.mocked(claimPasswordResetRequest).mockResolvedValue("allowed");
    generateLink.mockResolvedValue(recoveryLink());
    vi.mocked(createAdminClient).mockReturnValue({
      auth: { admin: { generateLink } },
    } as unknown as ReturnType<typeof createAdminClient>);
  });

  afterEach(() => {
    consoleError.mockRestore();
    vi.unstubAllEnvs();
  });

  it("rejects an invalid email without generating or sending anything", async () => {
    await expect(sendPasswordReset(initial, form("not-an-email"))).resolves.toEqual({
      ok: false,
      message: "Enter a valid email address.",
    });

    expect(ensureDefaultAdmin).not.toHaveBeenCalled();
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendAuthEmail).not.toHaveBeenCalled();
  });

  it("returns the generic response for a valid non-administrator address", async () => {
    await expect(sendPasswordReset(initial, form("someone@example.com"))).resolves.toEqual({
      ok: true,
      message: generic,
    });

    expect(generateLink).not.toHaveBeenCalled();
    expect(sendAuthEmail).not.toHaveBeenCalled();
  });

  it("generates a recovery link and sends it through the canonical site URL", async () => {
    await expect(sendPasswordReset(initial, form(" ADMIN@Example.com "))).resolves.toEqual({
      ok: true,
      message: generic,
    });

    expect(generateLink).toHaveBeenCalledWith({
      type: "recovery",
      email: adminEmail,
      options: { redirectTo: "https://site.example/auth/callback" },
    });
    expect(claimPasswordResetRequest).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111");
    expect(sendAuthEmail).toHaveBeenCalledWith(
      adminEmail,
      "Reset your dashboard password",
      expect.stringContaining("https://site.example/auth/callback?token_hash=abc123&amp;type=recovery"),
      expect.stringContaining("https://site.example/auth/callback?token_hash=abc123&type=recovery"),
    );
  });

  it("returns the generic response when generateLink throws", async () => {
    generateLink.mockRejectedValue(new Error("provider detail"));

    await expect(sendPasswordReset(initial, form(adminEmail))).resolves.toEqual({
      ok: true,
      message: generic,
    });
    expect(sendAuthEmail).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith("Password reset request failed.");
  });

  it("returns the generic response when generateLink returns an error", async () => {
    generateLink.mockResolvedValue({
      data: { properties: null, user: null },
      error: { message: "rate limited" },
    });

    await expect(sendPasswordReset(initial, form(adminEmail))).resolves.toEqual({
      ok: true,
      message: generic,
    });
    expect(sendAuthEmail).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith("Password reset request failed.");
  });

  it("returns the generic response when email delivery fails", async () => {
    vi.mocked(sendAuthEmail).mockResolvedValue({ ok: false, reason: "provider detail" });

    await expect(sendPasswordReset(initial, form(adminEmail))).resolves.toEqual({
      ok: true,
      message: generic,
    });
    expect(sendAuthEmail).toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith("Password reset email delivery failed.");
  });

  it("returns the generic response without sending when the request is throttled", async () => {
    vi.mocked(claimPasswordResetRequest).mockResolvedValue("throttled");

    await expect(sendPasswordReset(initial, form(adminEmail))).resolves.toEqual({
      ok: true,
      message: generic,
    });
    expect(claimPasswordResetRequest).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111");
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendAuthEmail).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("fails safely without sending when the request limit check errors", async () => {
    vi.mocked(claimPasswordResetRequest).mockResolvedValue("error");

    await expect(sendPasswordReset(initial, form(adminEmail))).resolves.toEqual({
      ok: true,
      message: generic,
    });
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendAuthEmail).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith("Password reset request limit check failed.");
  });

  it("returns the generic response when bootstrap is unavailable", async () => {
    vi.mocked(ensureDefaultAdmin).mockResolvedValue({ ok: false, reason: "database-error" });

    await expect(sendPasswordReset(initial, form(adminEmail))).resolves.toEqual({
      ok: true,
      message: generic,
    });
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendAuthEmail).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith("Password reset request failed: bootstrap unavailable.");
  });
});
