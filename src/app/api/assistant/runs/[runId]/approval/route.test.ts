import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { approveRun } = vi.hoisted(() => ({ approveRun: vi.fn(async () => {}) }));
vi.mock("@/lib/auth", () => ({
  getSessionUser: async () => ({ id: "u1", emailVerified: true }),
  isBootstrapAdmin: async () => true,
}));
vi.mock("@/lib/assistant/hermes", () => ({ approveRun }));

const origin = "http://x";
const context = { params: Promise.resolve({ runId: "r1" }) };

function request(body: unknown, from: string | null = origin, contentType = "application/json") {
  const headers = new Headers({ "content-type": contentType });
  if (from !== null) headers.set("origin", from);
  return new Request("http://x/api/assistant/runs/r1/approval", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  approveRun.mockClear();
  vi.stubEnv("BETTER_AUTH_URL", origin);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it("forwards an explicit approval decision", async () => {
  const { POST } = await import("./route");
  const response = await POST(request({ requestId: "req1", executionGeneration: 3, choice: "once" }), context);
  expect(response.status).toBe(204);
  expect(approveRun).toHaveBeenCalledWith("r1", { requestId: "req1", executionGeneration: 3, choice: "once" });
});

it("forwards an exact request ID for gateways without an execution generation", async () => {
  const { POST } = await import("./route");
  const response = await POST(request({ requestId: "req1", choice: "deny" }), context);
  expect(response.status).toBe(204);
  expect(approveRun).toHaveBeenCalledWith("r1", { requestId: "req1", choice: "deny" });
});

it("rejects a malformed decision", async () => {
  approveRun.mockClear();
  const { POST } = await import("./route");
  const response = await POST(request({ requestId: "", executionGeneration: 0, choice: "maybe" }), context);
  expect(response.status).toBe(400);
  expect(approveRun).not.toHaveBeenCalled();
});

it("rejects other origins and non-JSON requests", async () => {
  const { POST } = await import("./route");
  const decision = { requestId: "req1", executionGeneration: 1, choice: "once" };
  expect((await POST(request(decision, "https://other.example"), context)).status).toBe(403);
  expect((await POST(request(decision, origin, "text/plain"), context)).status).toBe(415);
  expect(approveRun).not.toHaveBeenCalled();
});

it("maps a gateway failure to its status with a generic message", async () => {
  approveRun.mockRejectedValueOnce(Object.assign(new Error("raw gateway detail"), { status: 503 }));
  const { POST } = await import("./route");
  const response = await POST(request({ requestId: "req1", executionGeneration: 1, choice: "deny" }), context);
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "The assistant is temporarily unavailable." });
});
