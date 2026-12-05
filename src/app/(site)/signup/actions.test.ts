import { beforeEach, expect, it, vi } from "vitest";

import { linkGuestBookingsToUser } from "@/lib/patient-auth";
import { signInPatient } from "./actions";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((path: string) => { throw new Error(path); }),
}));
vi.mock("@/lib/auth-bootstrap", () => ({ getBootstrapAdmin: async () => ({ userId: "admin", email: "admin@example.com" }) }));
vi.mock("@/lib/auth-attempt-limit", () => ({ claimPatientAuth: async () => true }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
const signInEmail = vi.fn();
vi.mock("@/lib/better-auth", () => ({ getAuth: () => ({ api: { signInEmail } }) }));
vi.mock("@/lib/patient-profile", () => ({ ensurePatientProfile: vi.fn() }));
vi.mock("@/lib/patient-auth", () => ({
  linkGuestBookingsToUser: vi.fn(),
  safeNextPath: vi.fn((path: string) => path),
  validatePatientSignup: vi.fn(),
}));

beforeEach(() => vi.clearAllMocks());

it("links verified guest bookings before redirecting directly to appointment details", async () => {
  const user = { id: "patient", email: "patient@example.com", emailVerified: true };
  signInEmail.mockResolvedValue({ user });
  const form = new FormData();
  form.set("email", user.email);
  form.set("password", "testpassword");
  form.set("next", "/account/bookings/appointment");

  await expect(signInPatient({ ok: false, message: "" }, form)).rejects.toThrow("/account/bookings/appointment");
  expect(linkGuestBookingsToUser).toHaveBeenCalledWith({ email: user.email, userId: user.id });
});
