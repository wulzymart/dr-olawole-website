import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getSessionUser: async () => ({ id: "u1", emailVerified: true }),
  isBootstrapAdmin: async () => true,
}));
vi.mock("@/lib/social/ai/generate", () => ({
  generateSocialAi: async () => ({ hooks: ["a", "b", "c"] }),
}));
vi.mock("server-only", () => ({}));

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_URL", "http://x");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it("requires an admin session and same-origin JSON", async () => {
  const { POST } = await import("./route");
  const body = JSON.stringify({ action: "hooks", text: "sleep", platform: "x" });
  expect((await POST(new Request("http://x/api/social/ai", { method: "POST", body }))).status).toBe(403);
  expect((await POST(new Request("http://x/api/social/ai", {
    method: "POST", headers: { origin: "http://x", "content-type": "application/json" }, body,
  }))).status).toBe(200);
});

it("returns a clean error when the provider fails", async () => {
  vi.doMock("@/lib/social/ai/generate", () => ({
    generateSocialAi: async () => { throw Object.assign(new Error("Provider is down."), { status: 502 }); },
  }));
  vi.resetModules();
  const { POST } = await import("./route");
  const response = await POST(new Request("http://x/api/social/ai", {
    method: "POST", headers: { origin: "http://x", "content-type": "application/json" },
    body: JSON.stringify({ action: "hooks", text: "sleep", platform: "x" }),
  }));
  expect(response.status).toBe(502);
  expect(await response.json()).toMatchObject({ error: "AI is temporarily unavailable." });
});

it("turns an arbitrary error status into a 503", async () => {
  vi.doMock("@/lib/social/ai/generate", () => ({
    generateSocialAi: async () => { throw Object.assign(new Error("Teapot."), { status: 418 }); },
  }));
  vi.resetModules();
  const { POST } = await import("./route");
  const response = await POST(new Request("http://x/api/social/ai", {
    method: "POST", headers: { origin: "http://x", "content-type": "application/json" },
    body: JSON.stringify({ action: "hooks", text: "sleep", platform: "x" }),
  }));
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: "AI is temporarily unavailable." });
});
