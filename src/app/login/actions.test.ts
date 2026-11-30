import { beforeEach, describe, expect, it, vi } from "vitest";
import { redirect } from "next/navigation";
import { ensureDefaultAdmin } from "@/lib/auth-bootstrap";
import { createClient } from "@/lib/supabase/server";
import { signIn, type LoginState } from "./actions";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(() => {
    throw new Error("NEXT_REDIRECT");
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth-bootstrap", () => ({ ensureDefaultAdmin: vi.fn() }));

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
    vi.mocked(createClient).mockResolvedValue({
      auth: { signInWithPassword },
    } as unknown as Awaited<ReturnType<typeof createClient>>);
    vi.mocked(ensureDefaultAdmin).mockResolvedValue({
      ok: true,
      userId: "11111111-1111-4111-8111-111111111111",
      email: "admin@example.com",
    });
  });

  it("rejects an invalid email without calling Supabase", async () => {
    await expect(signIn(initial, form("not-an-email", "password"))).resolves.toEqual({
      ok: false,
      message: "Enter a valid email address.",
    });

    expect(createClient).not.toHaveBeenCalled();
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("rejects a missing password without calling Supabase", async () => {
    await expect(signIn(initial, form("admin@example.com", ""))).resolves.toEqual({
      ok: false,
      message: "Enter your password.",
    });

    expect(createClient).not.toHaveBeenCalled();
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("returns a safe message when bootstrap is unavailable", async () => {
    vi.mocked(ensureDefaultAdmin).mockResolvedValue({ ok: false, reason: "database-error" });

    await expect(signIn(initial, form("admin@example.com", "password"))).resolves.toEqual({
      ok: false,
      message: "Sign-in is temporarily unavailable. Please try again shortly.",
    });

    expect(createClient).not.toHaveBeenCalled();
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("returns one generic message for rejected credentials", async () => {
    signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "Invalid login credentials" },
    });

    await expect(signIn(initial, form(" ADMIN@Example.com ", "wrong-password"))).resolves.toEqual({
      ok: false,
      message: "Email or password is incorrect.",
    });

    expect(signInWithPassword).toHaveBeenCalledWith({
      email: "admin@example.com",
      password: "wrong-password",
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it("signs in and redirects to the dashboard", async () => {
    await expect(signIn(initial, form(" ADMIN@Example.com ", "correct-password"))).rejects.toThrow("NEXT_REDIRECT");

    expect(ensureDefaultAdmin).toHaveBeenCalledOnce();
    expect(signInWithPassword).toHaveBeenCalledWith({
      email: "admin@example.com",
      password: "correct-password",
    });
    expect(redirect).toHaveBeenCalledWith("/dashboard");
  });
});
