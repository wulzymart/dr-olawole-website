import { afterEach, expect, it, vi } from "vitest";
import { HermesError, startRun } from "./hermes";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/secrets", () => ({ getSecret: async () => "fixture" }));

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("creates a run with the session, instructions and an idempotency key", async () => {
  vi.stubEnv("HERMES_GATEWAY_URL", "http://hermes.example");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("http://hermes.example/v1/runs");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer fixture");
    expect(JSON.parse(String(init.body))).toMatchObject({ input: "Hello", session_id: "s1", instructions: "brand" });
    expect(new Headers(init.headers).get("idempotency-key")).toBe("msg-1");
    return Response.json({ run_id: "r1", status: "started" });
  }));
  await expect(startRun({ input: "Hello", sessionId: "s1", instructions: "brand", idempotencyKey: "msg-1" }))
    .resolves.toEqual({ runId: "r1" });
});

it("maps health states", async () => {
  vi.stubEnv("HERMES_GATEWAY_URL", "http://hermes.example");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
  await expect((await import("./hermes")).hermesHealth()).resolves.toBe("unauthorized");
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
  await expect((await import("./hermes")).hermesHealth()).resolves.toBe("unreachable");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: "ok" })));
  await expect((await import("./hermes")).hermesHealth()).resolves.toBe("ok");
});

it("maps gateway failures without leaking the key", async () => {
  vi.stubEnv("HERMES_GATEWAY_URL", "http://hermes.example");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
  let error: unknown;
  try {
    await startRun({ input: "Hello", sessionId: "s1", instructions: "brand" });
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(HermesError);
  expect((error as HermesError).status).toBe(401);
  expect((error as HermesError).message).not.toContain("fixture");
});
