import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSecret } from "@/lib/secrets";
import { createHermesSession, HermesError, hermesHealth, runEvents, startRun } from "./hermes";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/secrets", () => ({ getSecret: vi.fn(async () => "fixture") }));

beforeEach(() => { vi.mocked(getSecret).mockReset().mockResolvedValue("fixture"); });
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
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("http://hermes.example/v1/models");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer fixture");
    return Response.json({ object: "list", data: [{ id: "hermes-agent" }] });
  }));
  await expect((await import("./hermes")).hermesHealth()).resolves.toBe("ok");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: "ok" })));
  await expect(hermesHealth()).resolves.toBe("unreachable");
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

it("uses HERMES_API_KEY when no key is saved in the dashboard", async () => {
  vi.mocked(getSecret).mockResolvedValueOnce(null);
  vi.stubEnv("HERMES_API_KEY", "env-key");
  vi.stubEnv("HERMES_GATEWAY_URL", "http://hermes.example");
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer env-key");
    return Response.json({ run_id: "r1", status: "started" });
  }));
  await expect(startRun({ input: "Hello", sessionId: "s1", instructions: "brand" }))
    .resolves.toEqual({ runId: "r1" });
});

it("prefers the environment key over a stale saved dashboard key", async () => {
  vi.stubEnv("HERMES_API_KEY", "env-key");
  vi.stubEnv("HERMES_GATEWAY_URL", "http://hermes.example");
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer env-key");
    return Response.json({ run_id: "r1", status: "started" });
  }));
  await startRun({ input: "Hello", sessionId: "s1", instructions: "brand" });
});

it("extracts a nested session ID and accepts the legacy flat format", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ object: "hermes.session", session: { id: "hs1" } }))
    .mockResolvedValueOnce(Response.json({ id: "hs2" }));
  vi.stubGlobal("fetch", fetch);
  await expect(createHermesSession("New conversation")).resolves.toEqual({ id: "hs1" });
  await expect(createHermesSession("New conversation")).resolves.toEqual({ id: "hs2" });
});

it("rejects malformed successful gateway responses", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ session: { id: "" } })));
  await expect(createHermesSession("New conversation")).rejects.toMatchObject({ status: 502 });
  await expect(startRun({ input: "Hello", sessionId: "s1", instructions: "brand" })).rejects.toMatchObject({ status: 502 });
  await expect(runEvents("r1")).rejects.toMatchObject({ status: 502 });
});

it("reuses a requested session ID when a concurrent create already succeeded", async () => {
  vi.stubEnv("HERMES_GATEWAY_URL", "http://hermes.example");
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ session: { id: "studio-c1" } }));
  vi.stubGlobal("fetch", fetch);
  await expect(createHermesSession("New conversation", "studio-c1")).resolves.toEqual({ id: "studio-c1" });
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ id: "studio-c1" });
  expect(fetch.mock.calls[1][0]).toBe("http://hermes.example/api/sessions/studio-c1");
});

it("keeps the unique gateway session title within Hermes' 100-character limit", async () => {
  const id = "studio-a38b7450-9532-4b99-bb7b-9c09667767d6";
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { title } = JSON.parse(String(init.body));
    expect(title.length).toBeLessThanOrEqual(100);
    expect(title).toContain(id);
    return Response.json({ session: { id } });
  });
  vi.stubGlobal("fetch", fetch);
  await expect(createHermesSession("A".repeat(60), id)).resolves.toEqual({ id });
});

it("treats a blank environment key as missing", async () => {
  vi.mocked(getSecret).mockResolvedValueOnce(null);
  vi.stubEnv("HERMES_API_KEY", "   ");
  await expect(startRun({ input: "Hello", sessionId: "s1", instructions: "brand" }))
    .rejects.toMatchObject({ status: 503 });
});
