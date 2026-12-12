import { describe, expect, it } from "vitest";
import { isPublicTestimonial } from "./testimonials";

describe("isPublicTestimonial", () => {
  it("requires both an active row and recorded consent", () => {
    expect(isPublicTestimonial({ is_active: true, consent_confirmed: true })).toBe(true);
    expect(isPublicTestimonial({ is_active: true, consent_confirmed: false })).toBe(false);
    expect(isPublicTestimonial({ is_active: false, consent_confirmed: true })).toBe(false);
  });
});
