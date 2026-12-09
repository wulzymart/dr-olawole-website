import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setAuthDepsForTest } from "@/lib/api/auth";
import { generateApiKey } from "@/lib/api/keys";
import { resetRateLimits } from "@/lib/api/rate-limit";

vi.mock("server-only", () => ({}));

const webhooks = vi.hoisted(() => ({
  createWebhook: vi.fn(),
  listWebhooks: vi.fn(),
}));
vi.mock("@/lib/social/webhooks/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/social/webhooks/service")>();
  return { ...actual, ...webhooks };
});

const { audit } = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock("@/lib/api/audit", () => ({ audit }));

const { key, prefix, hash } = generateApiKey();
const webhookId = "33333333-3333-4333-8333-333333333333";

let scopes: string[] = [];

const request = (path: string, method = "GET", init: RequestInit = {}) =>
  new Request(`http://x${path}`, {
    ...init,
    method,
    headers: { authorization: `Bearer ${key}`, ...(init.headers as Record<string, string> | undefined) },
  });

const jsonRequest = (path: string, body: unknown) =>
  request(path, "POST", { headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const context = { params: Promise.resolve({}) };

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimits();
  scopes = [];
  setAuthDepsForTest({ lookup: async () => ({ key_hash: hash, scopes, revoked_at: null }) });
  webhooks.listWebhooks.mockResolvedValue([]);
});

afterEach(() => setAuthDepsForTest(undefined));

it("requires an API key", async () => {
  const { GET } = await import("./route");
  const response = await GET(new Request("http://x/api/v1/webhooks"), context);
  expect(response.status).toBe(401);
});

it("enforces webhooks:manage before listing", async () => {
  scopes = ["posts:read"];
  const { GET } = await import("./route");
  const response = await GET(request("/api/v1/webhooks"), context);
  expect(response.status).toBe(403);
  expect(webhooks.listWebhooks).not.toHaveBeenCalled();
});

it("lists webhooks without their secrets", async () => {
  scopes = ["webhooks:manage"];
  webhooks.listWebhooks.mockResolvedValue([{
    id: webhookId,
    url: "https://example.com/hook",
    events: ["post.published"],
    active: true,
    last_delivery_at: "2026-12-08T10:00:00.000Z",
    last_status: 200,
    created_at: "2026-12-01T10:00:00.000Z",
  }]);

  const { GET } = await import("./route");
  const response = await GET(request("/api/v1/webhooks"), context);

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    webhooks: [{ id: webhookId, url: "https://example.com/hook", events: ["post.published"], active: true }],
  });
});

it("rejects an invalid webhook URL", async () => {
  scopes = ["webhooks:manage"];

  const { POST } = await import("./route");
  const response = await POST(
    jsonRequest("/api/v1/webhooks", { url: "not-a-url", events: ["post.published"] }),
    context,
  );

  expect(response.status).toBe(400);
  expect(webhooks.createWebhook).not.toHaveBeenCalled();
});

it("creates a webhook, returns the secret once and audits it", async () => {
  scopes = ["webhooks:manage"];
  webhooks.createWebhook.mockResolvedValue({ id: webhookId, secret: "whsec_once" });

  const { POST } = await import("./route");
  const response = await POST(
    jsonRequest("/api/v1/webhooks", { url: "https://example.com/hook", events: ["post.published", "inbox.message"] }),
    context,
  );

  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ id: webhookId, secret: "whsec_once" });
  expect(webhooks.createWebhook).toHaveBeenCalledWith({
    url: "https://example.com/hook",
    events: ["post.published", "inbox.message"],
  });
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({
    actor: `api:${prefix}`,
    action: "webhook.create",
    resource: "webhook",
    resourceId: webhookId,
  }));
  expect(JSON.stringify(audit.mock.calls)).not.toContain("whsec_once");
});
