import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { updatePassword, type ResetPasswordState } from "./actions";
import { getRecoveryAccess } from "./access";
import { RECOVERY_GRANT_COOKIE, resetAdminPassword } from "@/lib/recovery-grant";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(() => {
    throw new Error("NEXT_REDIRECT");
  }),
}));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("./access", () => ({ getRecoveryAccess: vi.fn() }));
vi.mock("@/lib/recovery-grant", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/recovery-grant")>();
  return { ...actual, resetAdminPassword: vi.fn() };
});

const initial: ResetPasswordState = { ok: false, message: "" };
const consumeGrant = vi.mocked(resetAdminPassword);
const TOKEN = "grant-token";
const cookieSet = vi.fn();

function form(password: string, confirmation: string) {
  const data = new FormData();
  data.set("password", password);
  data.set("confirmation", confirmation);
  return data;
}

describe("updatePassword", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRecoveryAccess).mockResolvedValue(TOKEN);
    consumeGrant.mockResolvedValue(true);
    vi.mocked(cookies).mockResolvedValue({
      set: cookieSet,
    } as unknown as Awaited<ReturnType<typeof cookies>>);
  });

  it("redirects when recovery access is missing", async () => {
    vi.mocked(getRecoveryAccess).mockResolvedValue(null);

    await expect(updatePassword(initial, form("new-password-123", "new-password-123"))).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(redirect).toHaveBeenCalledWith("/forgot-password?error=recovery-required");
    expect(resetAdminPassword).not.toHaveBeenCalled();
  });

  it("rejects a short password without consuming the grant", async () => {
    await expect(updatePassword(initial, form("short", "short"))).resolves.toEqual({
      ok: false,
      message: "Use at least 12 characters for your new password.",
    });

    expect(resetAdminPassword).not.toHaveBeenCalled();
  });

  it("rejects a mismatched confirmation without consuming the grant", async () => {
    await expect(updatePassword(initial, form("new-password-123", "different-password"))).resolves.toEqual({
      ok: false,
      message: "The passwords do not match.",
    });

    expect(resetAdminPassword).not.toHaveBeenCalled();
  });

  it("rejects an expired or reused grant without updating the password", async () => {
    consumeGrant.mockResolvedValue(false);

    await expect(updatePassword(initial, form("new-password-123", "new-password-123"))).resolves.toEqual({
      ok: false,
      message: "This password-reset link has expired or was already used. Request a new one.",
    });

  });

  it("consumes the grant, updates the password, clears the cookie, signs out, and redirects", async () => {
    await expect(updatePassword(initial, form("new-password-123", "new-password-123"))).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(consumeGrant).toHaveBeenCalledWith(TOKEN, "new-password-123");
    expect(cookieSet).toHaveBeenCalledWith(RECOVERY_GRANT_COOKIE, "", { path: "/reset-password", maxAge: 0 });
    expect(redirect).toHaveBeenCalledWith("/login?reset=success");
  });

  it("reports failure and preserves the grant when the transaction rolls back", async () => {
    consumeGrant.mockRejectedValue(new Error("database error"));
    expect(await updatePassword(initial, form("new-password-123", "new-password-123"))).toMatchObject({ ok: false });
    expect(cookieSet).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });
});
