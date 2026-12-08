import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setAuthDepsForTest } from "@/lib/api/auth";
import { generateApiKey } from "@/lib/api/keys";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { ArticleError } from "@/lib/articles/service";

vi.mock("server-only", () => ({}));

const articles = vi.hoisted(() => ({
  saveArticle: vi.fn(),
  publishArticle: vi.fn(),
  deleteArticle: vi.fn(),
  listArticles: vi.fn(),
  getArticle: vi.fn(),
}));
vi.mock("@/lib/articles/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/articles/service")>();
  return { ...actual, ...articles };
});

const { audit } = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock("@/lib/api/audit", () => ({ audit }));

const { key, prefix, hash } = generateApiKey();
const articleId = "11111111-1111-4111-8111-111111111111";
const mediaId = "22222222-2222-4222-8222-222222222222";

const articleRow = {
  id: articleId,
  slug: "sleep-and-blood-pressure",
  title: "Sleep and blood pressure",
  excerpt: "What the evidence says.",
  content_html: "<p>Body</p>",
  content_json: null,
  cover_url: null,
  status: "published",
  published_at: "2026-12-01T08:00:00.000Z",
  tags: ["sleep"],
  cover_media_id: mediaId,
  cover_alt: "A bed",
  category: "sleep",
  seo_title: "Sleep and BP",
  seo_description: "Short description.",
  og_title: null,
  og_description: null,
  og_image_url: null,
};

const articleJson = {
  id: articleId,
  slug: "sleep-and-blood-pressure",
  title: "Sleep and blood pressure",
  excerpt: "What the evidence says.",
  status: "published",
  publishedAt: "2026-12-01T08:00:00.000Z",
  url: "/articles/sleep-and-blood-pressure",
  warnings: [],
};

let scopes: string[] = [];

const request = (path: string, method = "GET", headers: Record<string, string> = {}) =>
  new Request(`http://x${path}`, { method, headers: { authorization: `Bearer ${key}`, ...headers } });

const jsonRequest = (
  path: string,
  method: string,
  body: unknown,
  headers: Record<string, string> = {},
) => new Request(`http://x${path}`, {
  method,
  headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

const context = { params: Promise.resolve({}) };
const idContext = (id = articleId) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimits();
  scopes = [];
  setAuthDepsForTest({ lookup: async () => ({ key_hash: hash, scopes, revoked_at: null }) });
});

afterEach(() => setAuthDepsForTest(undefined));

it("requires an API key", async () => {
  const { GET } = await import("./route");
  const response = await GET(new Request("http://x/api/v1/articles"), context);
  expect(response.status).toBe(401);
});

it("enforces articles:read before listing", async () => {
  scopes = ["posts:read"];
  const { GET } = await import("./route");
  const response = await GET(request("/api/v1/articles"), context);
  expect(response.status).toBe(403);
  expect(articles.listArticles).not.toHaveBeenCalled();
});

it("lists articles with their URL and SEO warnings", async () => {
  scopes = ["articles:read"];
  articles.listArticles.mockResolvedValue([articleRow]);

  const { GET } = await import("./route");
  const response = await GET(request("/api/v1/articles"), context);

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ articles: [articleJson] });
});

it("creates an article, audits it and returns its URL and warnings", async () => {
  scopes = ["articles:write"];
  articles.saveArticle.mockResolvedValue({ id: articleId, slug: "sleep-and-blood-pressure" });

  const { POST } = await import("./route");
  const response = await POST(jsonRequest("/api/v1/articles", "POST", {
    title: "Sleep and blood pressure",
    excerpt: "What the evidence says.",
    contentHtml: "<p>Body</p>",
    tags: ["sleep"],
    seoTitle: "Sleep and BP",
    coverMediaId: mediaId,
  }), context);

  expect(articles.saveArticle).toHaveBeenCalledWith(expect.objectContaining({
    title: "Sleep and blood pressure",
    content_html: "<p>Body</p>",
    content_json: null,
    cover_url: null,
    cover_media_id: mediaId,
    seo_title: "Sleep and BP",
    tags: ["sleep"],
    status: "draft",
  }));
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({
    actor: `api:${prefix}`,
    action: "article.create",
    resource: "article",
    resourceId: articleId,
  }));
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({
    id: articleId,
    slug: "sleep-and-blood-pressure",
    url: "/articles/sleep-and-blood-pressure",
    warnings: [],
  });
});

it("rejects a create without a title", async () => {
  scopes = ["articles:write"];
  const { POST } = await import("./route");
  const response = await POST(jsonRequest("/api/v1/articles", "POST", { excerpt: "No title" }), context);

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  expect(articles.saveArticle).not.toHaveBeenCalled();
});

it("rejects a create the editor schema would refuse", async () => {
  scopes = ["articles:write"];
  const { POST } = await import("./route");
  // The API schema requires a title; the editor enforces its 3-character minimum.
  const response = await POST(jsonRequest("/api/v1/articles", "POST", { title: "T" }), context);

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  expect(articles.saveArticle).not.toHaveBeenCalled();
});

it("maps an article save error to its status", async () => {
  scopes = ["articles:write"];
  articles.saveArticle.mockRejectedValue(new ArticleError("slug_taken"));

  const { POST } = await import("./route");
  const response = await POST(jsonRequest("/api/v1/articles", "POST", { title: "Sleep and blood pressure" }), context);

  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: { code: "article_error" } });
  expect(audit).not.toHaveBeenCalled();
});

it("rejects a non-UUID article id", async () => {
  scopes = ["articles:read"];
  const { GET } = await import("./[id]/route");
  const response = await GET(request("/api/v1/articles/not-a-uuid"), idContext("not-a-uuid"));

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  expect(articles.getArticle).not.toHaveBeenCalled();
});

it("returns one article", async () => {
  scopes = ["articles:read"];
  articles.getArticle.mockResolvedValue(articleRow);

  const { GET } = await import("./[id]/route");
  const response = await GET(request(`/api/v1/articles/${articleId}`), idContext());

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ article: articleJson });
});

it("returns 404 for a missing article", async () => {
  scopes = ["articles:read"];
  articles.getArticle.mockResolvedValue(null);

  const { GET } = await import("./[id]/route");
  const response = await GET(request(`/api/v1/articles/${articleId}`), idContext());

  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
});

it("updates an article and audits the write", async () => {
  scopes = ["articles:write"];
  articles.getArticle.mockResolvedValue(articleRow);
  articles.saveArticle.mockResolvedValue({ id: articleId, slug: "sleep-and-blood-pressure" });

  const { PATCH } = await import("./[id]/route");
  const response = await PATCH(
    jsonRequest(`/api/v1/articles/${articleId}`, "PATCH", {
      title: "Sleep and blood pressure",
      excerpt: "What the evidence says.",
      tags: ["sleep"],
      coverMediaId: mediaId,
      status: "published",
    }),
    idContext(),
  );

  expect(articles.saveArticle).toHaveBeenCalledWith(expect.objectContaining({
    id: articleId,
    title: "Sleep and blood pressure",
    status: "published",
  }));
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({
    actor: `api:${prefix}`,
    action: "article.update",
    resourceId: articleId,
  }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    id: articleId,
    slug: "sleep-and-blood-pressure",
    url: "/articles/sleep-and-blood-pressure",
    warnings: [],
  });
});

it("keeps the stored document when a patch changes only the title", async () => {
  scopes = ["articles:write"];
  articles.getArticle.mockResolvedValue(articleRow);
  articles.saveArticle.mockResolvedValue({ id: articleId, slug: "sleep-and-blood-pressure" });

  const { PATCH } = await import("./[id]/route");
  const response = await PATCH(
    jsonRequest(`/api/v1/articles/${articleId}`, "PATCH", { title: "New title" }),
    idContext(),
  );

  expect(articles.saveArticle).toHaveBeenCalledWith(expect.objectContaining({
    id: articleId,
    title: "New title",
    content_html: "<p>Body</p>",
    tags: ["sleep"],
    status: "published",
  }));
  expect(response.status).toBe(200);
});

it("keeps the stored external cover URL when a patch only changes the title", async () => {
  scopes = ["articles:write"];
  articles.getArticle.mockResolvedValue({
    ...articleRow,
    cover_media_id: null,
    cover_url: "https://example.com/cover.jpg",
  });
  articles.saveArticle.mockResolvedValue({ id: articleId, slug: "sleep-and-blood-pressure" });

  const { PATCH } = await import("./[id]/route");
  const response = await PATCH(
    jsonRequest(`/api/v1/articles/${articleId}`, "PATCH", { title: "New title" }),
    idContext(),
  );

  expect(articles.saveArticle).toHaveBeenCalledWith(expect.objectContaining({
    id: articleId,
    title: "New title",
    cover_url: "https://example.com/cover.jpg",
  }));
  expect(response.status).toBe(200);
});

it("prefers a patched HTML body over the stored JSON document", async () => {
  scopes = ["articles:write"];
  articles.getArticle.mockResolvedValue({ ...articleRow, content_json: { type: "doc", content: [] } });
  articles.saveArticle.mockResolvedValue({ id: articleId, slug: "sleep-and-blood-pressure" });

  const { PATCH } = await import("./[id]/route");
  const response = await PATCH(
    jsonRequest(`/api/v1/articles/${articleId}`, "PATCH", { contentHtml: "<p>New body</p>" }),
    idContext(),
  );

  expect(articles.saveArticle).toHaveBeenCalledWith(expect.objectContaining({
    content_html: "<p>New body</p>",
    content_json: null,
  }));
  expect(response.status).toBe(200);
});

it("returns 404 when updating a missing article", async () => {
  scopes = ["articles:write"];
  articles.getArticle.mockResolvedValue(null);

  const { PATCH } = await import("./[id]/route");
  const response = await PATCH(
    jsonRequest(`/api/v1/articles/${articleId}`, "PATCH", { title: "Sleep and blood pressure" }),
    idContext(),
  );

  expect(response.status).toBe(404);
  expect(articles.saveArticle).not.toHaveBeenCalled();
});

it("maps a missing article on update to 404", async () => {
  scopes = ["articles:write"];
  articles.getArticle.mockResolvedValue(articleRow);
  articles.saveArticle.mockRejectedValue(new ArticleError("not_found"));

  const { PATCH } = await import("./[id]/route");
  const response = await PATCH(
    jsonRequest(`/api/v1/articles/${articleId}`, "PATCH", { title: "Sleep and blood pressure" }),
    idContext(),
  );

  expect(response.status).toBe(404);
});

it("deletes an article and audits it", async () => {
  scopes = ["articles:write"];
  articles.deleteArticle.mockResolvedValue(undefined);

  const { DELETE } = await import("./[id]/route");
  const response = await DELETE(request(`/api/v1/articles/${articleId}`, "DELETE"), idContext());

  expect(articles.deleteArticle).toHaveBeenCalledWith(articleId);
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({
    actor: `api:${prefix}`,
    action: "article.delete",
    resourceId: articleId,
  }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: articleId });
});

it("refuses to publish an article with an empty body", async () => {
  scopes = ["articles:write"];
  articles.getArticle.mockResolvedValue({ ...articleRow, status: "draft", content_html: "<p> </p>" });

  const { POST } = await import("./[id]/publish/route");
  const response = await POST(request(`/api/v1/articles/${articleId}/publish`, "POST"), idContext());

  expect(response.status).toBe(400);
  expect(articles.publishArticle).not.toHaveBeenCalled();
});

it("publishes an article and audits it", async () => {
  scopes = ["articles:write"];
  articles.getArticle.mockResolvedValue({ ...articleRow, status: "draft", content_html: "<p>Body</p>" });
  articles.publishArticle.mockResolvedValue({
    id: articleId,
    slug: "sleep-and-blood-pressure",
    url: "/articles/sleep-and-blood-pressure",
  });

  const { POST } = await import("./[id]/publish/route");
  const response = await POST(request(`/api/v1/articles/${articleId}/publish`, "POST"), idContext());

  expect(articles.publishArticle).toHaveBeenCalledWith(articleId);
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({
    actor: `api:${prefix}`,
    action: "article.publish",
    resourceId: articleId,
  }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    id: articleId,
    slug: "sleep-and-blood-pressure",
    url: "/articles/sleep-and-blood-pressure",
  });
});

it("returns 404 when publishing a missing article", async () => {
  scopes = ["articles:write"];
  articles.getArticle.mockResolvedValue(null);

  const { POST } = await import("./[id]/publish/route");
  const response = await POST(request(`/api/v1/articles/${articleId}/publish`, "POST"), idContext());

  expect(response.status).toBe(404);
  expect(articles.publishArticle).not.toHaveBeenCalled();
});
