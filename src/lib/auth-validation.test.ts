import { describe, expect, it } from "vitest";
import { isValidEmail, normaliseEmail, validateNewPassword } from "./auth-validation";

describe("authentication validation", () => {
  it("normalises email addresses", () => {
    expect(normaliseEmail("  ADMIN@Example.COM ")).toBe("admin@example.com");
  });

  it("validates email addresses", () => {
    expect(isValidEmail("admin@example.com")).toBe(true);
    expect(isValidEmail("  ADMIN@Example.COM ")).toBe(true);
    expect(isValidEmail("not-an-email")).toBe(false);
  });

  it("accepts a valid new password", () => {
    expect(validateNewPassword("123456789012", "123456789012")).toEqual({ ok: true, password: "123456789012" });
  });

  it("rejects a short new password", () => {
    expect(validateNewPassword("short", "short")).toEqual({ ok: false, message: "Use at least 12 characters for your new password." });
  });

  it("rejects a password over 72 bytes", () => {
    expect(validateNewPassword("x".repeat(73), "x".repeat(73))).toEqual({ ok: false, message: "Use no more than 72 bytes for your new password." });
  });

  it("measures the password maximum in UTF-8 bytes", () => {
    expect(validateNewPassword("é".repeat(37), "é".repeat(37))).toEqual({ ok: false, message: "Use no more than 72 bytes for your new password." });
  });

  it("accepts the exact 72-byte boundary", () => {
    const password = "x".repeat(72);
    expect(validateNewPassword(password, password)).toEqual({ ok: true, password });
  });

  it("rejects mismatched confirmation", () => {
    expect(validateNewPassword("123456789012", "different-password")).toEqual({ ok: false, message: "The passwords do not match." });
  });

  it("does not trim password values", () => {
    const password = "  123456789012  ";
    expect(validateNewPassword(password, password)).toEqual({ ok: true, password });
  });
});
