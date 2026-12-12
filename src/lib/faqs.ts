import { z } from "zod";
import type { Faq } from "./types";

export const faqInput = z.object({
  id: z.uuid().optional(),
  question: z.string().trim().min(5).max(200),
  answer: z.string().trim().min(10).max(2000),
  category: z.string().trim().max(60).nullable().default(null),
  is_active: z.boolean().default(true),
  sort_order: z.number().int().min(0).max(9999).default(0),
});

export function faqJsonLd(faqs: Pick<Faq, "question" | "answer">[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };
}
