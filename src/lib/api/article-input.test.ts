import { expect, it, vi } from "vitest";
import { articleInput, toEditorInput } from "./article-input";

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
