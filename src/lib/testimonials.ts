import { z } from "zod";
import type { Testimonial } from "./types";

export const testimonialInput = z.object({
  id: z.uuid().optional(),
  author_name: z.string().trim().min(2).max(80),
  context: z.string().trim().max(120).default(""),
  quote: z.string().trim().min(10).max(600),
  consent_confirmed: z.boolean().default(false),
  is_active: z.boolean().default(true),
  is_featured: z.boolean().default(false),
  sort_order: z.number().int().min(0).max(9999).default(0),
});

export function isPublicTestimonial(t: Pick<Testimonial, "is_active" | "consent_confirmed">): boolean {
  return t.is_active && t.consent_confirmed;
}
