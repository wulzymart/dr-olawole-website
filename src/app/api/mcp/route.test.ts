import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setAuthDepsForTest } from "@/lib/api/auth";
import { generateApiKey } from "@/lib/api/keys";
import { resetRateLimits } from "@/lib/api/rate-limit";

vi.mock("server-only", () => ({}));

const { key, hash } = generateApiKey();
const context = { params: Promise.resolve({}) };

const rpc = (body: unknown) =>
  new Request("http://x/api/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

beforeEach(() => {
  resetRateLimits();
  setAuthDepsForTest({ lookup: async () => ({ key_hash: hash, scopes: [], revoked_at: null }) });
});

afterEach(() => setAuthDepsForTest(undefined));

it("requires an API key", async () => {
  const { POST } = await import("./route");
  const response = await POST(new Request("http://x/api/mcp", { method: "POST", body: "{}" }), context);
  expect(response.status).toBe(401);
});

it("answers initialize requests as JSON", async () => {
  const { POST } = await import("./route");
  const response = await POST(rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }), context);

  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({
    jsonrpc: "2.0",
    id: 1,
    result: { protocolVersion: expect.any(String), serverInfo: { name: "dr-olawole-studio" } },
  });
});

it("lists the studio tools the key can use", async () => {
  setAuthDepsForTest({ lookup: async () => ({ key_hash: hash, scopes: ["posts:read"], revoked_at: null }) });
  const { POST } = await import("./route");
  const response = await POST(rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }), context);

  const { result } = await response.json();
  const names = result.tools.map((tool: { name: string }) => tool.name);
  expect(names).toContain("post_get");
  expect(names).not.toContain("post_create");
});

it("returns a parse error for malformed JSON", async () => {
  const { POST } = await import("./route");
  const response = await POST(rpc("{not json"), context);

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32700 } });
});

it("returns 202 with no body for notifications", async () => {
  const { POST } = await import("./route");
  const response = await POST(rpc({ jsonrpc: "2.0", method: "notifications/initialized" }), context);

  expect(response.status).toBe(202);
  expect(await response.text()).toBe("");
});

it("rejects GET and DELETE because the server is stateless", async () => {
  const { GET, DELETE } = await import("./route");
  for (const handler of [GET, DELETE]) {
    const response = await handler(new Request("http://x/api/mcp"), context);
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  }
});
