import { expect, it, vi } from "vitest";
import { socialPostToArticleDraft } from "./expand";

vi.mock("server-only", () => ({}));

it("saves the AI expansion as a draft article", async () => {
  const saved: unknown[] = [];
  await socialPostToArticleDraft("p1", {
    loadPost: async () => ({ id: "p1", body: "Sleep and BP", targets: [] }),
    generate: async () => ({ title: "Sleep and blood pressure", excerpt: "What we know", contentHtml: "<p>Long</p>" }),
    saveArticle: async (input) => { saved.push(input); return { id: "a1", slug: "sleep-and-blood-pressure" }; },
  });
  expect(saved).toEqual([expect.objectContaining({ title: "Sleep and blood pressure", status: "draft", content_html: "<p>Long</p>" })]);
});

it("feeds the body and every target text to the AI and sanitizes the saved HTML", async () => {
  const actions: unknown[] = [];
  const saved: unknown[] = [];
  await socialPostToArticleDraft("p1", {
    loadPost: async () => ({
      id: "p1",
      body: "Sleep and BP",
      targets: [{ content: "Sleep and BP" }, { content: "Measure it at home" }],
    }),
    generate: async (action) => {
      actions.push(action);
      return { title: "Sleep", excerpt: "", contentHtml: "<p>Long</p><script>alert(1)</script>" };
    },
    saveArticle: async (input) => { saved.push(input); return { id: "a1", slug: "sleep" }; },
  });

  expect(actions).toEqual([{ action: "expand", postId: "p1", text: "Sleep and BP\n\nMeasure it at home" }]);
  expect(saved).toEqual([expect.objectContaining({ content_html: "<p>Long</p>" })]);
});

it("refuses a post that does not exist", async () => {
  await expect(socialPostToArticleDraft("p1", {
    loadPost: async () => null,
    generate: async () => ({ title: "Sleep", excerpt: "", contentHtml: "<p>Long</p>" }),
    saveArticle: async () => ({ id: "a1", slug: "sleep" }),
  })).rejects.toThrow("That post could not be found.");
});

it("refuses a post with no text to expand", async () => {
  await expect(socialPostToArticleDraft("p1", {
    loadPost: async () => ({ id: "p1", body: "  ", targets: [] }),
    generate: async () => ({ title: "Sleep", excerpt: "", contentHtml: "<p>Long</p>" }),
    saveArticle: async () => ({ id: "a1", slug: "sleep" }),
  })).rejects.toThrow("This post has no text to expand.");
});
