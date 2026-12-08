import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setAuthDepsForTest } from "@/lib/api/auth";
import { generateApiKey } from "@/lib/api/keys";
import { resetRateLimits } from "@/lib/api/rate-limit";

vi.mock("server-only", () => ({}));

const social = vi.hoisted(() => {
  class StudioError extends Error {
    readonly status: number;

    constructor(status: number, message: string) {
      super(message);
      this.name = "StudioError";
      this.status = status;
    }
  }
  return {
    StudioError,
    createPost: vi.fn(),
    listPosts: vi.fn(),
    getPost: vi.fn(),
    updatePost: vi.fn(),
    cancelPost: vi.fn(),
    publishPost: vi.fn(),
  };
});
vi.mock("@/lib/social/posts", () => social);

const { audit } = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock("@/lib/api/audit", () => ({ audit }));

const { key, prefix, hash } = generateApiKey();
const postId = "11111111-1111-4111-8111-111111111111";
const mediaId = "22222222-2222-4222-8222-222222222222";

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
const idContext = (id = postId) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimits();
  scopes = [];
  setAuthDepsForTest({ lookup: async () => ({ key_hash: hash, scopes, revoked_at: null }) });
});

afterEach(() => setAuthDepsForTest(undefined));

it("requires an API key", async () => {
  const { GET } = await import("./route");
  const response = await GET(new Request("http://x/api/v1/posts"), context);
  expect(response.status).toBe(401);
});

it("enforces posts:read before listing", async () => {
  scopes = ["accounts:read"];
  const { GET } = await import("./route");
  const response = await GET(request("/api/v1/posts"), context);
  expect(response.status).toBe(403);
  expect(social.listPosts).not.toHaveBeenCalled();
});

it("lists posts with the parsed filters", async () => {
  scopes = ["posts:read"];
  social.listPosts.mockResolvedValue([{
    id: postId,
    title: "Hello",
    status: "scheduled",
    scheduled_at: "2026-12-08T09:00:00.000Z",
    source: "api",
    tags: ["hiv"],
  }]);

  const { GET } = await import("./route");
  const response = await GET(request(
    "/api/v1/posts?from=2026-12-01T00:00:00Z&to=2026-12-31T23:59:59Z&status=scheduled&platform=x&unscheduled=false",
  ), context);

  expect(social.listPosts).toHaveBeenCalledWith({
    from: "2026-12-01T00:00:00Z",
    to: "2026-12-31T23:59:59Z",
    status: "scheduled",
    platform: "x",
    unscheduled: false,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    posts: [{
      id: postId,
      title: "Hello",
      status: "scheduled",
      scheduledAt: "2026-12-08T09:00:00.000Z",
      source: "api",
      tags: ["hiv"],
    }],
  });
});

it("rejects an unknown list filter", async () => {
  scopes = ["posts:read"];
  const { GET } = await import("./route");
  const response = await GET(request("/api/v1/posts?platform=nope"), context);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  expect(social.listPosts).not.toHaveBeenCalled();
});

it("creates a post with the idempotency key and audits it", async () => {
  scopes = ["posts:write"];
  social.createPost.mockResolvedValue({ id: postId });

  const { POST } = await import("./route");
  const response = await POST(
    jsonRequest("/api/v1/posts", "POST", { body: "Hello", targets: [{ platform: "x", kind: "post" }] }, {
      "idempotency-key": "abc",
    }),
    context,
  );

  expect(social.createPost).toHaveBeenCalledWith(
    expect.objectContaining({ body: "Hello" }),
    "api",
    { idempotencyKey: "abc" },
  );
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({
    actor: `api:${prefix}`,
    action: "post.create",
    resource: "post",
    resourceId: postId,
  }));
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ id: postId });
});

it("maps an account-resolution failure to a 400 with its message", async () => {
  scopes = ["posts:write"];
  social.createPost.mockRejectedValue(new social.StudioError(400, "Connect an account for X."));

  const { POST } = await import("./route");
  const response = await POST(
    jsonRequest("/api/v1/posts", "POST", { targets: [{ platform: "x", kind: "post" }] }),
    context,
  );

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: { code: "invalid_request", message: "Connect an account for X." },
  });
  expect(audit).not.toHaveBeenCalled();
});

it("rejects an over-long idempotency key", async () => {
  scopes = ["posts:write"];
  const { POST } = await import("./route");
  const response = await POST(
    jsonRequest("/api/v1/posts", "POST", { targets: [{ platform: "x", kind: "post" }] }, {
      "idempotency-key": "a".repeat(256),
    }),
    context,
  );

  expect(response.status).toBe(400);
  expect(social.createPost).not.toHaveBeenCalled();
});

it("refuses a PATCH with only posts:read", async () => {
  scopes = ["posts:read"];
  const { PATCH } = await import("./[id]/route");
  const response = await PATCH(
    jsonRequest(`/api/v1/posts/${postId}`, "PATCH", { body: "Changed" }),
    idContext(),
  );

  expect(response.status).toBe(403);
  expect(social.updatePost).not.toHaveBeenCalled();
});

it("rejects a non-UUID post id", async () => {
  scopes = ["posts:read"];
  const { GET } = await import("./[id]/route");
  const response = await GET(request("/api/v1/posts/not-a-uuid"), idContext("not-a-uuid"));

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  expect(social.getPost).not.toHaveBeenCalled();
});

it("returns a post with its targets and media", async () => {
  scopes = ["posts:read"];
  social.getPost.mockResolvedValue({
    id: postId,
    title: "Hello",
    status: "scheduled",
    targets: [{ id: "t1", platform: "x", kind: "post", content: "Hi", status: "scheduled" }],
    media: [{ id: "m1", media_id: mediaId, position: 0, alt: "" }],
  });

  const { GET } = await import("./[id]/route");
  const response = await GET(request(`/api/v1/posts/${postId}`), idContext());

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    post: {
      id: postId,
      title: "Hello",
      status: "scheduled",
      targets: [{ id: "t1", platform: "x", kind: "post", content: "Hi", status: "scheduled" }],
      media: [{ id: "m1", mediaId, position: 0, alt: "" }],
    },
  });
});

it("returns 404 for a missing post", async () => {
  scopes = ["posts:read"];
  social.getPost.mockResolvedValue(null);

  const { GET } = await import("./[id]/route");
  const response = await GET(request(`/api/v1/posts/${postId}`), idContext());

  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
});

it("updates a post and audits the write", async () => {
  scopes = ["posts:write"];
  social.updatePost.mockResolvedValue(undefined);

  const { PATCH } = await import("./[id]/route");
  const response = await PATCH(
    jsonRequest(`/api/v1/posts/${postId}`, "PATCH", { body: "Changed" }),
    idContext(),
  );

  expect(social.updatePost).toHaveBeenCalledWith(postId, { body: "Changed" });
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({
    actor: `api:${prefix}`,
    action: "post.update",
    resourceId: postId,
  }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: postId });
});

it("maps a StudioError from an update to its status", async () => {
  scopes = ["posts:write"];
  social.updatePost.mockRejectedValue(
    new social.StudioError(409, "A post with published or publishing targets cannot be edited."),
  );

  const { PATCH } = await import("./[id]/route");
  const response = await PATCH(
    jsonRequest(`/api/v1/posts/${postId}`, "PATCH", { body: "Changed" }),
    idContext(),
  );

  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({
    error: {
      code: "studio_error",
      message: "A post with published or publishing targets cannot be edited.",
    },
  });
});

it("cancels a post on DELETE and audits it", async () => {
  scopes = ["posts:write"];
  social.getPost.mockResolvedValue({ id: postId, targets: [] });
  social.cancelPost.mockResolvedValue(undefined);

  const { DELETE } = await import("./[id]/route");
  const response = await DELETE(request(`/api/v1/posts/${postId}`, "DELETE"), idContext());

  expect(social.cancelPost).toHaveBeenCalledWith(postId);
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "post.cancel", resourceId: postId }));
  expect(response.status).toBe(200);
});

it("publishes now and audits the write", async () => {
  scopes = ["posts:write"];
  social.publishPost.mockResolvedValue(undefined);

  const { POST } = await import("./[id]/publish/route");
  const response = await POST(request(`/api/v1/posts/${postId}/publish`, "POST"), idContext());

  expect(social.publishPost).toHaveBeenCalledWith(postId);
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({
    actor: `api:${prefix}`,
    action: "post.publish",
    resourceId: postId,
  }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: postId });
});

it("rate limits publish actions per key", async () => {
  scopes = ["posts:write"];
  social.publishPost.mockResolvedValue(undefined);

  const { POST } = await import("./[id]/publish/route");
  for (let i = 0; i < 10; i += 1) {
    expect((await POST(request(`/api/v1/posts/${postId}/publish`, "POST"), idContext())).status).toBe(200);
  }

  const limited = await POST(request(`/api/v1/posts/${postId}/publish`, "POST"), idContext());
  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
  expect(await limited.json()).toMatchObject({ error: { code: "rate_limited" } });
  expect(social.publishPost).toHaveBeenCalledTimes(10);
});

it("cancels queued targets and audits it", async () => {
  scopes = ["posts:write"];
  social.getPost.mockResolvedValue({ id: postId, targets: [] });
  social.cancelPost.mockResolvedValue(undefined);

  const { POST } = await import("./[id]/cancel/route");
  const response = await POST(request(`/api/v1/posts/${postId}/cancel`, "POST"), idContext());

  expect(social.cancelPost).toHaveBeenCalledWith(postId);
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "post.cancel", resourceId: postId }));
  expect(response.status).toBe(200);
});

it("rate limits cancel actions into the publish bucket", async () => {
  scopes = ["posts:write"];
  social.getPost.mockResolvedValue({ id: postId, targets: [] });
  social.cancelPost.mockResolvedValue(undefined);

  const { POST } = await import("./[id]/cancel/route");
  for (let i = 0; i < 10; i += 1) {
    expect((await POST(request(`/api/v1/posts/${postId}/cancel`, "POST"), idContext())).status).toBe(200);
  }

  const limited = await POST(request(`/api/v1/posts/${postId}/cancel`, "POST"), idContext());
  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
  expect(social.cancelPost).toHaveBeenCalledTimes(10);
});
