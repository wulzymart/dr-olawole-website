import { afterEach, describe, expect, it, vi } from "vitest";
import { editorialAiRequestSchema, suggestEditorialText } from "./ai";

const ai = vi.hoisted(() => ({ resolveAiConfig: vi.fn() }));
vi.mock("./config", () => ai);
vi.mock("server-only", () => ({}));

const draft = {
  editorSessionId: "dc8f0db0-94fd-440d-9cd2-1a4884cc8f66",
  field: "seoTitle",
  text: "",
  title: "Planning a routine checkup",
  excerpt: "What to bring to a scheduled appointment.",
  targetKeyword: { keyword: "routine checkup", country: "Nigeria", countryCode: 2566, language: "English", languageCode: "en" },
} as const;

const chatResponse = {
  id: "chatcmpl-fixture",
  object: "chat.completion",
  created: 1700000000,
  model: "fixture-model",
  choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "  A routine checkup in Nigeria  " } }],
  usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
};

const responsesResponse = {
  id: "resp_fixture",
  object: "response",
  status: "completed",
  output: [
    { id: "reasoning", type: "reasoning", summary: [{ type: "summary_text", text: "Reasoning metadata" }] },
    { id: "message", type: "message", role: "assistant", status: "completed", content: [
      { type: "output_text", text: "A routine checkup in Nigeria", annotations: [] },
    ] },
  ],
};

function configured(name: "opencode-zen" | "opencode-go" | "openrouter", protocol: "chat" | "responses", model: string) {
  const url = {
    "opencode-zen": `https://opencode.ai/inference/openai/v1/${protocol === "chat" ? "chat/completions" : "responses"}`,
    "opencode-go": `https://opencode.ai/inference/go/openai/v1/${protocol === "chat" ? "chat/completions" : "responses"}`,
    openrouter: "https://openrouter.ai/api/v1/chat/completions",
  }[name];
  ai.resolveAiConfig.mockResolvedValue({ provider: name, config: { name, url, apiKey: `${name}-key`, protocol, model } });
  return url;
}

afterEach(() => vi.unstubAllGlobals());

describe("editorial AI runtime", () => {
  it.each([
    ["opencode-zen", "chat", "glm-5.3-flash"],
    ["opencode-go", "chat", "glm-5.3-flash"],
    ["openrouter", "chat", "openai/gpt-4o-mini"],
    ["opencode-zen", "responses", "gpt-5.4-mini"],
    ["opencode-go", "responses", "gpt-6-luna"],
  ] as const)("sends %s %s requests to the resolved endpoint and reads its text", async (provider, protocol, model) => {
    const url = configured(provider, protocol, model);
    const transport = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json(protocol === "chat" ? chatResponse : responsesResponse));
    vi.stubGlobal("fetch", transport);
    await expect(suggestEditorialText(draft)).resolves.toBe("A routine checkup in Nigeria");
    expect(transport).toHaveBeenCalledTimes(1);
    const [target, request] = transport.mock.calls[0];
    expect(target).toBe(url);
    expect(request?.method).toBe("POST");
    expect(request?.redirect).toBe("error");
    const headers = new Headers(request?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${provider}-key`);
    expect(headers.get("x-opencode-session")).toBe(provider === "opencode-go" ? draft.editorSessionId : null);
    expect(headers.get("user-agent")).toBe(provider === "opencode-go" ? "dr-olawole-website/0.1 (article editorial suggestions)" : null);
    const payload = JSON.parse(String(request?.body));
    expect(payload.model).toBe(model);
    const messages = protocol === "chat" ? payload.messages : payload.input;
    expect(messages).toHaveLength(2);
    expect(messages[0]).toEqual({ role: "system", content: expect.stringContaining("existing facts") });
    expect(JSON.parse(messages[1].content)).toEqual({
      text: "", title: "Planning a routine checkup", excerpt: "What to bring to a scheduled appointment.",
      targetKeyword: { keyword: "routine checkup", country: "Nigeria", language: "English" },
    });
    if (protocol === "chat") expect(payload.max_tokens).toBeGreaterThan(0);
    else expect(payload).toMatchObject({ store: false, max_output_tokens: expect.any(Number) });
  });

  it("returns 503 without calling a provider when nothing is configured", async () => {
    const transport = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", transport);
    ai.resolveAiConfig.mockResolvedValue({ provider: "OpenRouter", config: null });
    await expect(suggestEditorialText(draft)).rejects.toMatchObject({ status: 503 });
    expect(transport).not.toHaveBeenCalled();
  });

  it("reuses the Go session across article fields and limits it to the header", async () => {
    configured("opencode-go", "chat", "glm-5.3-flash");
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(chatResponse));
    vi.stubGlobal("fetch", transport);
    await suggestEditorialText(draft);
    await suggestEditorialText({ ...draft, field: "title" });
    const otherSession = "1bb047e1-c9b8-4421-92f5-17b4800df9fc";
    await suggestEditorialText({ ...draft, editorSessionId: otherSession });
    expect(transport.mock.calls.map(([, request]) => new Headers(request?.headers).get("x-opencode-session")))
      .toEqual([draft.editorSessionId, draft.editorSessionId, otherSession]);
    for (const [, request] of transport.mock.calls) {
      expect(String(request?.body)).not.toContain("editorSessionId");
      expect(String(request?.body)).not.toContain(draft.editorSessionId);
      expect(String(request?.body)).not.toContain(otherSession);
    }
  });

  it("leaves selected rewrites scoped to their excerpt", async () => {
    configured("openrouter", "chat", "openai/gpt-4o-mini");
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(chatResponse));
    vi.stubGlobal("fetch", transport);
    await suggestEditorialText({ ...draft, field: "body", text: "Bring a medication list." });
    const payload = JSON.parse(String(transport.mock.calls[0]?.[1]?.body));
    expect(JSON.parse(payload.messages[1].content)).toEqual({
      text: "Bring a medication list.",
      targetKeyword: { keyword: "routine checkup", country: "Nigeria", language: "English" },
    });
  });

  it.each([
    ["provider quota", () => Promise.resolve(Response.json({ error: "secret details" }, { status: 429 })), 429],
    ["authentication rejected", () => Promise.resolve(Response.json({ error: "secret details" }, { status: 401 })), 502],
    ["network", () => Promise.reject(new Error("secret details")), 502],
    ["malformed", () => Promise.resolve(new Response("secret details")), 502],
    ["truncated", () => Promise.resolve(Response.json({ choices: [{ ...chatResponse.choices[0], finish_reason: "length" }] })), 502],
    ["overlong", () => Promise.resolve(Response.json({ choices: [{ finish_reason: "stop", message: { content: "x".repeat(121) } }] })), 502],
  ] as const)("reports a safe error for %s", async (_label, fixture, status) => {
    configured("openrouter", "chat", "openai/gpt-4o-mini");
    vi.stubGlobal("fetch", fixture);
    await expect(suggestEditorialText(draft)).rejects.toMatchObject({
      status, message: expect.not.stringContaining("secret details"),
    });
  });

  it("rejects unknown fields, unrelated properties, missing content and oversized selections", () => {
    expect(editorialAiRequestSchema.safeParse({ ...draft, field: "consultation" }).success).toBe(false);
    expect(editorialAiRequestSchema.safeParse({ ...draft, accountEmail: "account@example.test" }).success).toBe(false);
    expect(editorialAiRequestSchema.safeParse({ ...draft, title: "", excerpt: "" }).success).toBe(false);
    expect(editorialAiRequestSchema.safeParse({ ...draft, field: "body", text: "x".repeat(1401) }).success).toBe(false);
    expect(editorialAiRequestSchema.safeParse({ ...draft, editorSessionId: "patient@example.test" }).success).toBe(false);
    expect(editorialAiRequestSchema.safeParse({ ...draft, editorSessionId: undefined }).success).toBe(false);
    expect(editorialAiRequestSchema.safeParse(draft).success).toBe(true);
  });
});
