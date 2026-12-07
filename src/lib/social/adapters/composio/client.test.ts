import { afterEach, expect, it, vi } from "vitest";
import { composioRequest, ComposioError } from "./client";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/secrets", () => ({ getSecret: async () => "fixture-key" }));

afterEach(() => vi.unstubAllGlobals());

it("calls Composio with the x-api-key header", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("https://backend.composio.dev/api/v3.1/tools");
    expect(new Headers(init.headers).get("x-api-key")).toBe("fixture-key");
    return Response.json({ items: [] });
  }));
  await expect(composioRequest("/tools")).resolves.toEqual({ items: [] });
});

it("maps auth, rate-limit and server failures", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
  await expect(composioRequest("/tools")).rejects.toMatchObject({ status: 401, retryable: false });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 429 })));
  await expect(composioRequest("/tools")).rejects.toMatchObject({ status: 429, retryable: true });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
  await expect(composioRequest("/tools")).rejects.toBeInstanceOf(ComposioError);
});

it("rejects a missing API key with an actionable message", async () => {
  vi.resetModules();
  vi.doMock("@/lib/secrets", () => ({ getSecret: async () => null }));
  const { composioRequest } = await import("./client");
  await expect(composioRequest("/tools")).rejects.toMatchObject({ status: 503 });
});
