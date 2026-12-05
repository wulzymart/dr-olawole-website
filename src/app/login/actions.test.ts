import { beforeEach, describe, expect, it, vi } from "vitest";
import { redirect } from "next/navigation";
import { getBootstrapAdmin } from "@/lib/auth-bootstrap";

import { signIn, type LoginState } from "./actions";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(() => {
    throw new Error("NEXT_REDIRECT");
  }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth-attempt-limit", () => ({ claimAdminSignIn: async () => true }));
vi.mock("@/lib/better-auth", () => ({ signInAdminWithPassword: (...args: unknown[]) => signInWithPassword(...args) }));
vi.mock("@/lib/auth-bootstrap", () => ({ getBootstrapAdmin: vi.fn() }));

const initial: LoginState = { ok: false, message: "" };
const signInWithPassword = vi.fn();

function form(email: string, password: string) {
  const data = new FormData();
  data.set("email", email);
  data.set("password", password);
  return data;
}

describe("signIn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signInWithPassword.mockResolvedValue({ data: {}, error: null });
    vi.mocked(getBootstrapAdmin).mockResolvedValue({
      userId: "11111111-1111-4111-8111-111111111111",
      email: "admin@example.com",
    });
  });

  it("rejects an invalid email before authentication", async () => {
    await expect(signIn(initial, form("not-an-email", "password"))).resolves.toEqual({
      ok: false,
      message: "Enter a valid email address.",
    });

    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("rejects a missing password before authentication", async () => {
    await expect(signIn(initial, form("admin@example.com", ""))).resolves.toEqual({
      ok: false,
      message: "Enter your password.",
    });

    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("returns a safe message when bootstrap is unavailable", async () => {
    vi.mocked(getBootstrapAdmin).mockResolvedValue(null);

    await expect(signIn(initial, form("admin@example.com", "password"))).resolves.toEqual({
      ok: false,
      message: "Sign-in is temporarily unavailable. Please try again shortly.",
    });

    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("returns one generic message for rejected credentials", async () => {
    signInWithPassword.mockRejectedValue(new Error("Invalid credentials"));

    await expect(signIn(initial, form(" ADMIN@Example.com ", "wrong-password"))).resolves.toEqual({
      ok: false,
      message: "Email or password is incorrect.",
    });

    expect(signInWithPassword).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", "admin@example.com", "wrong-password", expect.any(Headers));
    expect(redirect).not.toHaveBeenCalled();
  });

  it("signs in and redirects to the dashboard", async () => {
    await expect(signIn(initial, form(" ADMIN@Example.com ", "correct-password"))).rejects.toThrow("NEXT_REDIRECT");

    expect(getBootstrapAdmin).toHaveBeenCalledOnce();
    expect(signInWithPassword).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", "admin@example.com", "correct-password", expect.any(Headers));
    expect(redirect).toHaveBeenCalledWith("/dashboard");
  });
});
