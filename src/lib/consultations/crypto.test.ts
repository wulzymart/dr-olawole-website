import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { open, seal } from "./crypto";

vi.mock("server-only", () => ({}));

const bookingId = "e11e587a-8fe7-4a3a-a18b-17e408dac308";
const otherBookingId = "69ecc966-1f98-4d6c-b3a1-bb5e19f93cd7";
const plaintext = "Fictional follow-up notes";
const keys = {
  current: Buffer.alloc(32, 1).toString("base64"),
  previous: Buffer.alloc(32, 2).toString("base64"),
};

beforeEach(() => {
  vi.stubEnv("CONSULTATION_ENCRYPTION_KEYS", JSON.stringify(keys));
  vi.stubEnv("CONSULTATION_ENCRYPTION_ACTIVE_KEY_ID", "current");
});

afterEach(() => vi.unstubAllEnvs());

describe("consultation encryption", () => {
  it("round-trips text, including an empty draft, with a fresh nonce each time", () => {
    const first = seal(bookingId, "note", plaintext);
    const second = seal(bookingId, "note", plaintext);
    expect(first).not.toContain(plaintext);
    expect(first).not.toBe(second);
    expect(open(bookingId, "note", first)).toBe(plaintext);
    expect(open(bookingId, "note", second)).toBe(plaintext);
    expect(open(bookingId, "draft", seal(bookingId, "draft", ""))).toBe("");
  });

  it("rejects tampering and moving ciphertext between fields or bookings", () => {
    const envelope = seal(bookingId, "note", plaintext);
    const parts = envelope.split(".");
    const bytes = Buffer.from(parts[4], "base64url");
    bytes[0] ^= 1;
    parts[4] = bytes.toString("base64url");
    expect(() => open(bookingId, "note", parts.join("."))).toThrow();
    expect(() => open(bookingId, "note", envelope + ".extra")).toThrow();
    expect(() => open(bookingId, "draft", envelope)).toThrow();
    expect(() => open(otherBookingId, "note", envelope)).toThrow();
  });

  it("reads older records while the original key is retained", () => {
    vi.stubEnv("CONSULTATION_ENCRYPTION_ACTIVE_KEY_ID", "previous");
    const old = seal(bookingId, "note", plaintext);
    vi.stubEnv("CONSULTATION_ENCRYPTION_ACTIVE_KEY_ID", "current");
    expect(open(bookingId, "note", old)).toBe(plaintext);
    vi.stubEnv("CONSULTATION_ENCRYPTION_KEYS", JSON.stringify({ current: keys.current }));
    expect(() => open(bookingId, "note", old)).toThrow();
  });

  it("fails closed for missing and malformed configuration", () => {
    vi.stubEnv("CONSULTATION_ENCRYPTION_KEYS", undefined);
    expect(() => seal(bookingId, "note", plaintext)).toThrow();
    vi.stubEnv("CONSULTATION_ENCRYPTION_KEYS", '{"current":"invalid"}');
    expect(() => seal(bookingId, "note", plaintext)).toThrow();
    vi.stubEnv("CONSULTATION_ENCRYPTION_KEYS", JSON.stringify(keys));
    vi.stubEnv("CONSULTATION_ENCRYPTION_ACTIVE_KEY_ID", "constructor");
    expect(() => seal(bookingId, "note", plaintext)).toThrow();
  });
});
