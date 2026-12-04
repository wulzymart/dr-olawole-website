import { beforeEach, expect, it, vi } from "vitest";
import { createClient } from "@/lib/supabase/server";
import { linkGuestBookingsToUser } from "@/lib/patient-auth";
import { signInPatient } from "./actions";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((path: string) => { throw new Error(path); }),
}));
vi.mock("@/lib/auth-bootstrap", () => ({ ensureDefaultAdmin: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/patient-auth", () => ({
  ensurePatientProfile: vi.fn(),
  linkGuestBookingsToUser: vi.fn(),
  safeNextPath: vi.fn((path: string) => path),
  validatePatientSignup: vi.fn(),
}));

beforeEach(() => vi.clearAllMocks());

it("links verified guest bookings before redirecting directly to appointment details", async () => {
  const user = { id: "patient", email: "patient@example.com", email_confirmed_at: "2026-12-03" };
  vi.mocked(createClient).mockResolvedValue({
    auth: { signInWithPassword: vi.fn().mockResolvedValue({ data: { user }, error: null }) },
    rpc: vi.fn().mockResolvedValue({ data: false }),
  } as never);
  const form = new FormData();
  form.set("email", user.email);
  form.set("password", "testpassword");
  form.set("next", "/account/bookings/appointment");

  await expect(signInPatient({ ok: false, message: "" }, form)).rejects.toThrow("/account/bookings/appointment");
  expect(linkGuestBookingsToUser).toHaveBeenCalledWith({ email: user.email, userId: user.id });
});
