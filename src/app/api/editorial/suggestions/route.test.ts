import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const auth = vi.hoisted(() => ({ getSessionUser: vi.fn(), isBootstrapAdmin: vi.fn() }));
vi.mock("@/lib/auth", () => auth);
const aiConfig = vi.hoisted(() => ({ resolveAiConfig: vi.fn() }));
vi.mock("@/lib/editorial/config", () => aiConfig);
vi.mock("server-only", () => ({}));

const origin = "https://editor.example.test";
const input = { editorSessionId: "dc8f0db0-94fd-440d-9cd2-1a4884cc8f66", field: "title", text: "Current article title", title: "Current article title", excerpt: "", targetKeyword: null };
const transport = vi.fn<typeof fetch>();
const config = { name: "openrouter", url: "https://openrouter.ai/api/v1/chat/completions", apiKey: "local-fixture", protocol: "chat", model: "openai/gpt-4o-mini" } as const;

function request(body: unknown = input, from: string | null = origin, contentType = "application/json") {
  const headers = new Headers({ "content-type": contentType });
  if (from !== null) headers.set("origin", from);
  return new Request(`${origin}/api/editorial/suggestions`, { method: "POST", headers, body: JSON.stringify(body) });
}

beforeEach(() => {
  auth.getSessionUser.mockResolvedValue({ id: "test-admin", emailVerified: true });
  auth.isBootstrapAdmin.mockResolvedValue(true);
  transport.mockReset().mockImplementation(async () => Response.json({
    choices: [{ finish_reason: "stop", message: { role: "assistant", content: "A suggested headline" } }],
  }));
  vi.stubGlobal("fetch", transport);
  vi.stubEnv("BETTER_AUTH_URL", origin);
  aiConfig.resolveAiConfig.mockResolvedValue({ provider: "OpenRouter", config });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("requires a signed-in, verified bootstrap administrator before forwarding editorial text", async () => {
  auth.getSessionUser.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "test-admin", emailVerified: false });
  auth.isBootstrapAdmin.mockResolvedValueOnce(false);
  expect((await POST(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(403);
  expect((await POST(request())).status).toBe(403);
  expect(transport).not.toHaveBeenCalled();
});

it("rejects other and omitted origins, non-JSON requests and unallowlisted payloads", async () => {
  expect((await POST(request(input, "https://other.example.test"))).status).toBe(403);
  expect((await POST(request(input, null))).status).toBe(403);
  expect((await POST(request(input, origin, "text/plain"))).status).toBe(415);
  expect((await POST(request({ ...input, consultation: "private message" }))).status).toBe(400);
  expect((await POST(request({ ...input, editorSessionId: "account@example.test" }))).status).toBe(400);
  expect((await POST(request({ ...input, editorSessionId: undefined }))).status).toBe(400);
  expect(transport).not.toHaveBeenCalled();
});

it("returns a plain-text suggestion with no caching for a genuine editor request", async () => {
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ suggestion: "A suggested headline" });
  expect(transport).toHaveBeenCalledTimes(1);
});

it("does not return or log provider secrets and editorial content on failure", async () => {
  const sensitive = "Unpublished article title";
  const apiKey = "local-fixture-sensitive-key";
  aiConfig.resolveAiConfig.mockResolvedValue({ provider: "OpenRouter", config: { ...config, apiKey } });
  const levels = ["debug", "error", "info", "log", "warn"] as const;
  const logs = levels.map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
  transport.mockRejectedValueOnce(new Error(`Fixture upstream traceback: ${sensitive} ${apiKey}`));
  const response = await POST(request({ ...input, text: sensitive, title: sensitive }));
  expect(response.status).toBe(502);
  const body = await response.text();
  expect(body).not.toContain(sensitive);
  expect(body).not.toContain(apiKey);
  const consoleOutput = logs.flatMap((log) => log.mock.calls).map(String).join(" ");
  expect(consoleOutput).not.toContain(sensitive);
  expect(consoleOutput).not.toContain(apiKey);
});
