import { expect, it, vi } from "vitest";
import { seoWarnings } from "./service";

vi.mock("server-only", () => ({}));

it("warns on weak SEO but never blocks", () => {
  expect(seoWarnings({ title: "A".repeat(70), excerpt: "", tags: [], cover_media_id: null, seo_title: null, seo_description: null }))
    .toEqual([
      "Title is 70 characters; search results cut around 60.",
      "Add an excerpt.",
      "Add at least one tag.",
      "Add a cover image.",
    ]);
  expect(seoWarnings({ title: "Sleep and blood pressure", excerpt: "What the evidence says.", tags: ["sleep"], cover_media_id: "m1", seo_title: "Sleep and blood pressure", seo_description: "Short description." }))
    .toEqual([]);
});
