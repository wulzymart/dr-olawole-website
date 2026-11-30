import { z } from "zod";

const emailSchema = z.email();

export function normaliseEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmail(raw: string): boolean {
  return emailSchema.safeParse(normaliseEmail(raw)).success;
}

export function validateNewPassword(
  password: string,
  confirmation: string,
): { ok: true; password: string } | { ok: false; message: string } {
  if (Array.from(password).length < 12) {
    return { ok: false, message: "Use at least 12 characters for your new password." };
  }
  if (new TextEncoder().encode(password).length > 72) {
    return { ok: false, message: "Use no more than 72 bytes for your new password." };
  }
  if (password !== confirmation) {
    return { ok: false, message: "The passwords do not match." };
  }
  return { ok: true, password };
}
