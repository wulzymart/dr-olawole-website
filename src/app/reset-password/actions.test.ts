import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { updatePassword, type ResetPasswordState } from "./actions";
import { getRecoveryAccess } from "./access";
import { RECOVERY_GRANT_COOKIE, consumeRecoveryGrant } from "@/lib/recovery-grant";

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
  return { ...actual, consumeRecoveryGrant: vi.fn() };
});

const initial: ResetPasswordState = { ok: false, message: "" };
const consumeGrant = vi.mocked(consumeRecoveryGrant);
const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const TOKEN = "grant-token";
const updateUser = vi.fn();
const signOut = vi.fn();
const cookieSet = vi.fn();

function form(password: string, confirmation: string) {
  const data = new FormData();
  data.set("password", password);
  data.set("confirmation", confirmation);
  return data;
}

function access() {
  return {
    supabase: { auth: { updateUser, signOut } },
    user: { id: ADMIN_ID, email: "admin@example.com" },
    grantToken: TOKEN,
  };
}

describe("updatePassword", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRecoveryAccess).mockResolvedValue(access() as unknown as Awaited<ReturnType<typeof getRecoveryAccess>>);
    consumeGrant.mockResolvedValue(true);
    updateUser.mockResolvedValue({ data: { user: { id: ADMIN_ID } }, error: null });
    signOut.mockResolvedValue({ error: null });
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
    expect(consumeRecoveryGrant).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("rejects a short password without consuming the grant", async () => {
    await expect(updatePassword(initial, form("short", "short"))).resolves.toEqual({
      ok: false,
      message: "Use at least 12 characters for your new password.",
    });

    expect(consumeRecoveryGrant).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("rejects a mismatched confirmation without consuming the grant", async () => {
    await expect(updatePassword(initial, form("new-password-123", "different-password"))).resolves.toEqual({
      ok: false,
      message: "The passwords do not match.",
    });

    expect(consumeRecoveryGrant).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("rejects an expired or reused grant without updating the password", async () => {
    consumeGrant.mockResolvedValue(false);

    await expect(updatePassword(initial, form("new-password-123", "new-password-123"))).resolves.toEqual({
      ok: false,
      message: "This password-reset link has expired or was already used. Request a new one.",
    });

    expect(updateUser).not.toHaveBeenCalled();
  });

  it("consumes the grant, updates the password, clears the cookie, signs out, and redirects", async () => {
    await expect(updatePassword(initial, form("new-password-123", "new-password-123"))).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(consumeGrant).toHaveBeenCalledWith(ADMIN_ID, TOKEN);
    expect(updateUser).toHaveBeenCalledWith({ password: "new-password-123" });
    expect(consumeGrant.mock.invocationCallOrder[0]).toBeLessThan(updateUser.mock.invocationCallOrder[0]);
    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({ name: RECOVERY_GRANT_COOKIE, value: "", path: "/reset-password", maxAge: 0 }),
    );
    expect(signOut).toHaveBeenCalledWith({ scope: "global" });
    expect(redirect).toHaveBeenCalledWith("/login?reset=success");
  });

  it("uses a truthful non-success redirect when global sign-out fails", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    signOut
      .mockResolvedValueOnce({ error: { message: "global sign-out unavailable" } })
      .mockResolvedValueOnce({ error: null });

    await expect(updatePassword(initial, form("new-password-123", "new-password-123"))).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(updateUser).toHaveBeenCalledWith({ password: "new-password-123" });
    expect(signOut).toHaveBeenNthCalledWith(1, { scope: "global" });
    expect(signOut).toHaveBeenNthCalledWith(2, { scope: "local" });
    expect(redirect).toHaveBeenCalledWith("/forgot-password?error=signout");
    expect(redirect).not.toHaveBeenCalledWith("/login?reset=success");
    expect(errorLog).toHaveBeenCalledWith("Password reset global sign-out failed.");
    errorLog.mockRestore();
  });

  it("still avoids the success redirect when both global and local sign-out throw", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    signOut
      .mockRejectedValueOnce(new Error("global network failure"))
      .mockRejectedValueOnce(new Error("local storage failure"));

    await expect(updatePassword(initial, form("new-password-123", "new-password-123"))).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(signOut).toHaveBeenNthCalledWith(2, { scope: "local" });
    expect(redirect).toHaveBeenCalledWith("/forgot-password?error=signout");
    expect(redirect).not.toHaveBeenCalledWith("/login?reset=success");
    errorLog.mockRestore();
  });

  it("returns a safe message when Supabase rejects the update", async () => {
    updateUser.mockResolvedValue({ data: { user: null }, error: { message: "weak password" } });

    await expect(updatePassword(initial, form("new-password-123", "new-password-123"))).resolves.toEqual({
      ok: false,
      message: "Could not update your password. Request a new reset link and try again.",
    });

    expect(signOut).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });
});
