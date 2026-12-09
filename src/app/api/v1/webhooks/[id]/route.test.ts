import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setAuthDepsForTest } from "@/lib/api/auth";
import { generateApiKey } from "@/lib/api/keys";
import { resetRateLimits } from "@/lib/api/rate-limit";

vi.mock("server-only", () => ({}));

const webhooks = vi.hoisted(() => ({ deleteWebhook: vi.fn() }));
vi.mock("@/lib/social/webhooks/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/social/webhooks/service")>();
  return { ...actual, ...webhooks };
});

const { audit } = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock("@/lib/api/audit", () => ({ audit }));

const { key, prefix, hash } = generateApiKey();
const webhookId = "33333333-3333-4333-8333-333333333333";

let scopes: string[] = [];

const request = (path: string) =>
  new Request(`http://x${path}`, { method: "DELETE", headers: { authorization: `Bearer ${key}` } });

const context = (id = webhookId) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimits();
  scopes = ["webhooks:manage"];
  setAuthDepsForTest({ lookup: async () => ({ key_hash: hash, scopes, revoked_at: null }) });
});

afterEach(() => setAuthDepsForTest(undefined));

it("requires an API key", async () => {
  const { DELETE } = await import("./route");
  const response = await DELETE(new Request("http://x/api/v1/webhooks/x", { method: "DELETE" }), context());
  expect(response.status).toBe(401);
});

it("rejects an id that is not a UUID before touching the service", async () => {
  const { DELETE } = await import("./route");
  const response = await DELETE(request("/api/v1/webhooks/not-a-uuid"), context("not-a-uuid"));

  expect(response.status).toBe(400);
  expect(webhooks.deleteWebhook).not.toHaveBeenCalled();
});

it("deletes a webhook and audits it", async () => {
  const { DELETE } = await import("./route");
  const response = await DELETE(request(`/api/v1/webhooks/${webhookId}`), context());

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: webhookId });
  expect(webhooks.deleteWebhook).toHaveBeenCalledWith(webhookId);
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({
    actor: `api:${prefix}`,
    action: "webhook.delete",
    resource: "webhook",
    resourceId: webhookId,
  }));
});
