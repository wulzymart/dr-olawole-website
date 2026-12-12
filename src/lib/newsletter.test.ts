import { describe, expect, it } from "vitest";
import { newToken, newsletterInput, normaliseSubscriberEmail, subscriberStatusAfter } from "./newsletter";

describe("normaliseSubscriberEmail", () => {
  it("trims and lowercases", () => {
    expect(normaliseSubscriberEmail("  A@B.com ")).toBe("a@b.com");
  });
});

describe("newsletterInput", () => {
  it("rejects a filled honeypot and a bad email", () => {
    expect(newsletterInput.safeParse({ email: "a@b.com", website: "bot" }).success).toBe(false);
    expect(newsletterInput.safeParse({ email: "nope", website: "" }).success).toBe(false);
    expect(newsletterInput.safeParse({ email: "a@b.com", website: "" }).success).toBe(true);
  });
});

describe("subscriberStatusAfter", () => {
  it("always needs reconfirmation, including after unsubscribe", () => {
    expect(subscriberStatusAfter(null)).toBe("pending");
    expect(subscriberStatusAfter("pending")).toBe("pending");
    expect(subscriberStatusAfter("unsubscribed")).toBe("pending");
  });
});

describe("newToken", () => {
  it("is a 64-char random hex", () => {
    const a = newToken();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(newToken());
  });
});
