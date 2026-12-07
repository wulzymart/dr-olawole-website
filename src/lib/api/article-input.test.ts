import { expect, it, vi } from "vitest";
import { articleInput, articlePatchInput, fromArticleRow, toEditorInput } from "./article-input";

vi.mock("server-only", () => ({}));

it("maps camelCase API fields to the editor input", () => {
  const parsed = articleInput.parse({
    title: "Sleep and blood pressure",
    excerpt: "What the evidence says.",
    contentHtml: "<p>Body</p>",
    tags: ["sleep"],
    seoTitle: "Sleep and BP",
  });
  expect(toEditorInput(parsed)).toMatchObject({
    title: "Sleep and blood pressure",
    content_html: "<p>Body</p>",
    seo_title: "Sleep and BP",
    status: "draft",
  });
});

it("requires a title and accepts either html or a tiptap document", () => {
  expect(articleInput.safeParse({}).success).toBe(false);
  expect(articleInput.safeParse({ title: "T", contentJson: { type: "doc", content: [] } }).success).toBe(true);
});

it("keeps patch fields optional and applies no defaults", () => {
  expect(articlePatchInput.parse({ title: "New title" })).toEqual({ title: "New title" });
});

it("maps a stored article row back to the API input shape", () => {
  const row = {
    slug: "sleep-and-blood-pressure",
    title: "Sleep and blood pressure",
    excerpt: "What the evidence says.",
    content_html: "<p>Body</p>",
    content_json: { type: "doc", content: [] },
    cover_media_id: "22222222-2222-4222-8222-222222222222",
    cover_alt: "A bed",
    category: "sleep",
    tags: ["sleep"],
    seo_title: "Sleep and BP",
    seo_description: "Short description.",
    og_title: "Sleep and BP",
    og_description: "Short description.",
    og_image_url: "https://example.com/og.png",
    status: "published" as const,
  };

  const input = fromArticleRow(row);

  expect(input).toEqual({
    title: "Sleep and blood pressure",
    slug: "sleep-and-blood-pressure",
    excerpt: "What the evidence says.",
    contentHtml: "<p>Body</p>",
    contentJson: { type: "doc", content: [] },
    coverMediaId: "22222222-2222-4222-8222-222222222222",
    coverAlt: "A bed",
    category: "sleep",
    tags: ["sleep"],
    seoTitle: "Sleep and BP",
    seoDescription: "Short description.",
    ogTitle: "Sleep and BP",
    ogDescription: "Short description.",
    ogImageUrl: "https://example.com/og.png",
    status: "published",
  });
  expect(articleInput.parse(input)).toEqual(input);
});
