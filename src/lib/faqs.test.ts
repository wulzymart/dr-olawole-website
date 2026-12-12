import { describe, expect, it } from "vitest";
import { faqInput, faqJsonLd } from "./faqs";

describe("faqInput", () => {
  it("requires a question and a real answer", () => {
    expect(faqInput.safeParse({ question: "Can I book online?", answer: "Yes, from the booking page.", is_active: true, sort_order: 0 }).success).toBe(true);
    expect(faqInput.safeParse({ question: "Hi", answer: "Too short", is_active: true, sort_order: 0 }).success).toBe(false);
  });
});

describe("faqJsonLd", () => {
  it("builds a FAQPage", () => {
    const json = faqJsonLd([{ question: "Q?", answer: "A." }]) as { "@type": string; mainEntity: { "@type": string; name: string; acceptedAnswer: { text: string } }[] };
    expect(json["@type"]).toBe("FAQPage");
    expect(json.mainEntity[0]).toMatchObject({ "@type": "Question", name: "Q?", acceptedAnswer: { "@type": "Answer", text: "A." } });
  });
});
