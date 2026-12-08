import { beforeEach, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { articleToSocialDrafts } from "./repurpose";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

const deps = {
  loadArticle: async () => ({ id: "art-1", title: "Sleep", content_html: "<p>Body</p>", status: "published" as const }),
  loadAccounts: async () => [{ platform: "x" as const }, { platform: "linkedin" as const }],
  generate: async () => [{ platform: "x" as const, kind: "post" as const, content: "Hello" }],
  createPost: async () => ({ id: "p1" }),
};

/** Stands in for the drizzle transaction: runs the work with a fake handle. */
function stubTransaction(tx: object) {
  vi.mocked(getDb).mockReturnValue({
    transaction: async (work: (handle: object) => Promise<unknown>) => work(tx),
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  stubTransaction({});
});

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

it("returns every created id and links each post to the article", async () => {
  const tx = {};
  stubTransaction(tx);
  const created: { options: unknown; db: unknown }[] = [];

  const result = await articleToSocialDrafts("art-1", {
    ...deps,
    generate: async () => [
      { platform: "x" as const, kind: "post" as const, content: "One" },
      { platform: "linkedin" as const, kind: "post" as const, content: "Two" },
    ],
    createPost: async (_input, _source, options, db) => {
      created.push({ options, db });
      return { id: `p${created.length}` };
    },
  });

  expect(result).toEqual({ postIds: ["p1", "p2"] });
  expect(created.map((entry) => entry.options)).toEqual([{ articleId: "art-1" }, { articleId: "art-1" }]);
  expect(created.every((entry) => entry.db === tx)).toBe(true);
});

it("keeps only drafts for connected platforms with a supported kind", async () => {
  const created: unknown[] = [];
  const result = await articleToSocialDrafts("art-1", {
    ...deps,
    loadAccounts: async () => [{ platform: "x" as const }],
    generate: async () => [
      { platform: "x" as const, kind: "post" as const, content: "Connected" },
      { platform: "instagram" as const, kind: "post" as const, content: "Not connected" },
      { platform: "x" as const, kind: "story" as const, content: "Unsupported kind" },
    ],
    createPost: async (input) => { created.push(input.targets[0]); return { id: `p${created.length}` }; },
  });

  expect(result).toEqual({ postIds: ["p1"] });
  expect(created).toEqual([expect.objectContaining({ platform: "x", kind: "post", content: "Connected" })]);
});

it("refuses a reply naming only unconnected platforms and creates nothing", async () => {
  const createPost = vi.fn(async () => ({ id: "p1" }));
  await expect(articleToSocialDrafts("art-1", {
    ...deps,
    loadAccounts: async () => [{ platform: "x" as const }],
    generate: async () => [
      { platform: "instagram" as const, kind: "post" as const, content: "One" },
      { platform: "tiktok" as const, kind: "video" as const, content: "Two" },
    ],
    createPost,
  })).rejects.toThrow("The AI suggested platforms you have not connected. Connect one or try again.");

  expect(createPost).not.toHaveBeenCalled();
});

it("keeps nothing when a later draft fails", async () => {
  const kept: string[] = [];
  const tx = {};
  vi.mocked(getDb).mockReturnValue({
    transaction: async (work: (handle: object) => Promise<unknown>) => {
      try {
        return await work(tx);
      } catch (error) {
        kept.length = 0; // the real transaction rolls the inserts back
        throw error;
      }
    },
  } as never);

  let calls = 0;
  await expect(articleToSocialDrafts("art-1", {
    ...deps,
    generate: async () => [
      { platform: "x" as const, kind: "post" as const, content: "One" },
      { platform: "linkedin" as const, kind: "post" as const, content: "Two" },
    ],
    createPost: async (_input, _source, _options, db) => {
      expect(db).toBe(tx);
      calls += 1;
      if (calls === 2) throw new Error("Connect an account for LinkedIn.");
      kept.push(`p${calls}`);
      return { id: `p${calls}` };
    },
  })).rejects.toThrow("Connect an account for LinkedIn.");

  expect(calls).toBe(2);
  expect(kept).toEqual([]);
});
