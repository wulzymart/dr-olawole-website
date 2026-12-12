import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendAuthEmail } from "@/lib/notify/send";
import { claimPasswordResetRequest } from "@/lib/password-reset-limit";
import { findUserIdByEmail, issueRecoveryLink } from "@/lib/recovery-grant";
import { sendPasswordReset, type ForgotPasswordState } from "./actions";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/notify/send", () => ({ sendAuthEmail: vi.fn() }));
vi.mock("@/lib/password-reset-limit", () => ({ claimPasswordResetRequest: vi.fn() }));
vi.mock("@/lib/recovery-grant", () => ({ findUserIdByEmail: vi.fn(), issueRecoveryLink: vi.fn() }));

const generic =
  "If an account exists for that address, a password-reset link is on its way. Check your inbox.";
const accountEmail = "patient@example.com";
const userId = "11111111-1111-4111-8111-111111111111";
const initial: ForgotPasswordState = { ok: false, message: "" };
const generateLink = vi.mocked(issueRecoveryLink);
let consoleError: ReturnType<typeof vi.spyOn>;

function form(email: string) {
  const data = new FormData();
  data.set("email", email);
  return data;
}

describe("sendPasswordReset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://build.example");
    vi.stubEnv("SITE_URL", "https://site.example");
    vi.mocked(findUserIdByEmail).mockResolvedValue(userId);
    vi.mocked(sendAuthEmail).mockResolvedValue({ ok: true });
    vi.mocked(claimPasswordResetRequest).mockResolvedValue("allowed");
    generateLink.mockResolvedValue("abc123");
  });

  afterEach(() => {
    consoleError.mockRestore();
    vi.unstubAllEnvs();
  });

  it("rejects an invalid email without looking anything up", async () => {
    await expect(sendPasswordReset(initial, form("not-an-email"))).resolves.toEqual({
      ok: false,
      message: "Enter a valid email address.",
    });

    expect(findUserIdByEmail).not.toHaveBeenCalled();
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendAuthEmail).not.toHaveBeenCalled();
  });

  it("returns the generic response when no account has that address", async () => {
    vi.mocked(findUserIdByEmail).mockResolvedValue(null);

    await expect(sendPasswordReset(initial, form("someone@example.com"))).resolves.toEqual({
      ok: true,
      message: generic,
    });

    expect(findUserIdByEmail).toHaveBeenCalledWith("someone@example.com");
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendAuthEmail).not.toHaveBeenCalled();
  });

  it("generates a recovery link for any account and sends it through the canonical site URL", async () => {
    await expect(sendPasswordReset(initial, form(" PATIENT@Example.com "))).resolves.toEqual({
      ok: true,
      message: generic,
    });

    expect(findUserIdByEmail).toHaveBeenCalledWith(accountEmail);
    expect(generateLink).toHaveBeenCalledWith(userId);
    expect(claimPasswordResetRequest).toHaveBeenCalledWith(userId);
    expect(sendAuthEmail).toHaveBeenCalledWith(
      accountEmail,
      "Reset your password",
      expect.stringContaining("https://site.example/auth/callback?token=abc123&amp;type=recovery"),
      expect.stringContaining("https://site.example/auth/callback?token=abc123&type=recovery"),
    );
  });

  it("returns the generic response when generateLink throws", async () => {
    generateLink.mockRejectedValue(new Error("provider detail"));

    await expect(sendPasswordReset(initial, form(accountEmail))).resolves.toEqual({
      ok: true,
      message: generic,
    });
    expect(sendAuthEmail).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith("Password reset request failed.");
  });

  it("returns the generic response when email delivery fails", async () => {
    vi.mocked(sendAuthEmail).mockResolvedValue({ ok: false, reason: "provider detail" });

    await expect(sendPasswordReset(initial, form(accountEmail))).resolves.toEqual({
      ok: true,
      message: generic,
    });
    expect(sendAuthEmail).toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith("Password reset email delivery failed.");
  });

  it("returns the generic response without sending when the request is throttled", async () => {
    vi.mocked(claimPasswordResetRequest).mockResolvedValue("throttled");

    await expect(sendPasswordReset(initial, form(accountEmail))).resolves.toEqual({
      ok: true,
      message: generic,
    });
    expect(claimPasswordResetRequest).toHaveBeenCalledWith(userId);
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendAuthEmail).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("fails safely without sending when the request limit check errors", async () => {
    vi.mocked(claimPasswordResetRequest).mockResolvedValue("error");

    await expect(sendPasswordReset(initial, form(accountEmail))).resolves.toEqual({
      ok: true,
      message: generic,
    });
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendAuthEmail).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith("Password reset request limit check failed.");
  });
});
