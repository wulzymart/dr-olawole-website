import { expect, it, vi } from "vitest";
import { articleToSocialDrafts } from "./repurpose";

vi.mock("server-only", () => ({}));

const deps = {
  loadArticle: async () => ({ id: "art-1", title: "Sleep", content_html: "<p>Body</p>", status: "published" as const }),
  generate: async () => [{ platform: "x" as const, kind: "post" as const, content: "Hello" }],
  createPost: async () => ({ id: "p1" }),
};

it("creates one linked post per generated draft", async () => {
  const created: unknown[] = [];
  await articleToSocialDrafts("art-1", {
    ...deps,
    createPost: async (input, source, options) => { created.push([input, source, options]); return { id: "p1" }; },
  });
  expect(created).toEqual([[expect.objectContaining({ targets: [expect.objectContaining({ platform: "x" })] }), "article", { articleId: "art-1" }]]);
});

it("refuses an unpublished article", async () => {
  await expect(articleToSocialDrafts("art-1", { ...deps, loadArticle: async () => ({ ...(await deps.loadArticle()), status: "draft" as const }) }))
    .rejects.toThrow("Only a published article can become social posts.");
});
