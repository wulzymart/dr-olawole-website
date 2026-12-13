import { describe, expect, it } from "vitest";
import { speakingEnquiryInput, speakingSettings } from "./speaking";

describe("speakingSettings", () => {
  it("accepts an empty default and rejects a bad url", () => {
    expect(speakingSettings.safeParse({ topics: [], formats: [], past: [], media_kit_url: null, enquiry_email: null }).success).toBe(true);
    expect(speakingSettings.safeParse({ topics: [], formats: [], past: [], media_kit_url: "not a url", enquiry_email: null }).success).toBe(false);
  });
});

describe("speakingEnquiryInput", () => {
  it("requires name, email and message and rejects a filled honeypot", () => {
    const base = { name: "Ada", email: "ada@example.com", organisation: "", topic: "Talk", message: "Please come and speak at our event.", honeypot: "" };
    expect(speakingEnquiryInput.safeParse(base).success).toBe(true);
    expect(speakingEnquiryInput.safeParse({ ...base, honeypot: "bot" }).success).toBe(false);
    expect(speakingEnquiryInput.safeParse({ ...base, email: "nope" }).success).toBe(false);
  });
});
