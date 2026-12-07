import { afterEach, describe, expect, it, vi } from "vitest";
import { AiModelsError, fetchProviderModels } from "./models";

vi.mock("server-only", () => ({}));
afterEach(() => vi.unstubAllGlobals());

const zen = { object: "list", data: [
  { id: "glm-5.3-flash", object: "model", name: "GLM 5.3 Flash", type: "chat", api: { "chat-completions": { base_url: "x" } } },
  { id: "gpt-5.4-mini", object: "model", name: "GPT 5.4 Mini", type: "chat", api: { responses: { base_url: "x" } } },
  { id: "claude-x", object: "model", name: "Claude X", type: "chat", api: { messages: { base_url: "x" } } },
  { id: "gemini-x", object: "model", name: "Gemini X", type: "chat", api: { "generate-content": { base_url: "x" } } },
  { id: "image-x", object: "model", name: "Image X", type: "image", api: { images: { base_url: "x" } } },
  { id: "no-api", object: "model", name: "No API", type: "chat" },
  { id: "minimax-m4", object: "model", name: "MiniMax M4", type: "chat", api: { "chat-completions": {}, messages: {} } },
  { id: "dual-model", object: "model", name: "Dual Model", type: "chat", api: { responses: {}, messages: {} } },
  { id: "glm-5.3-flash", object: "model", name: "GLM Duplicate", type: "chat", api: { "chat-completions": {} } },
] };

const openrouter = { data: [
  { id: "openai/gpt-4o", name: "GPT-4o", architecture: { output_modalities: ["text"] } },
  { id: "x/image-only", name: "Image Only", architecture: { output_modalities: ["image"] } },
  { id: "x/no-modality", name: "No Modality" },
] };

describe("fetchProviderModels", () => {
  it("keeps supported chat/responses models, dedupes and sorts them", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json(zen));
    vi.stubGlobal("fetch", transport);
    expect(await fetchProviderModels("opencode-zen", "zen-key")).toEqual([
      { id: "dual-model", name: "Dual Model", protocol: "responses" },
      { id: "glm-5.3-flash", name: "GLM 5.3 Flash", protocol: "chat" },
      { id: "gpt-5.4-mini", name: "GPT 5.4 Mini", protocol: "responses" },
      { id: "minimax-m4", name: "MiniMax M4", protocol: "chat" },
    ]);
    expect(transport.mock.calls[0]?.[0]).toBe("https://opencode.ai/inference/v1/models");
    const headers = new Headers(transport.mock.calls[0]?.[1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer zen-key");
    expect(transport.mock.calls[0]?.[1]?.redirect).toBe("error");
  });

  it("lists Go models from the Go endpoint and sends no key when none is saved", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [
      { id: "gpt-6-luna", name: "GPT 6 Luna", type: "chat", api: { responses: {} } },
    ] }));
    vi.stubGlobal("fetch", transport);
    expect(await fetchProviderModels("opencode-go", null)).toEqual([
      { id: "gpt-6-luna", name: "GPT 6 Luna", protocol: "responses" },
    ]);
    expect(transport.mock.calls[0]?.[0]).toBe("https://opencode.ai/inference/go/v1/models");
    expect(new Headers(transport.mock.calls[0]?.[1]?.headers).get("authorization")).toBeNull();
  });

  it("keeps OpenRouter models that can return text", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(Response.json(openrouter)));
    expect(await fetchProviderModels("openrouter", "or-key")).toEqual([
      { id: "openai/gpt-4o", name: "GPT-4o", protocol: "chat" },
      { id: "x/no-modality", name: "No Modality", protocol: "chat" },
    ]);
  });

  it.each([
    ["rejected key", () => Promise.resolve(Response.json({ error: "secret details" }, { status: 401 })), "The provider rejected the saved API key."],
    ["network", () => Promise.reject(new Error("secret details")), "Could not load models from the provider. Try again."],
    ["malformed", () => Promise.resolve(Response.json({ nope: true })), "Could not load models from the provider. Try again."],
  ] as const)("reports a safe error for %s", async (_label, fixture, message) => {
    vi.stubGlobal("fetch", fixture);
    await expect(fetchProviderModels("openrouter", "key")).rejects.toMatchObject({ message, constructor: AiModelsError });
    await expect(fetchProviderModels("openrouter", "key")).rejects.not.toThrow(/secret details/);
  });
});
