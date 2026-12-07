import { describe, expect, it, vi } from "vitest";
import { editorialAiStatus, resolveAiConfig } from "./config";

vi.mock("server-only", () => ({}));

const row = { provider: "opencode-go", protocol: "responses", model: "gpt-6-luna" };
const loaders = (settings: typeof row | null, secret: string | null) => ({
  settings: async () => settings,
  secret: async () => secret,
});

describe("resolveAiConfig", () => {
  it("resolves a saved provider, protocol, model and secret", async () => {
    expect(await resolveAiConfig(loaders(row, "go-key"))).toEqual({
      provider: "OpenCode Go",
      config: {
        name: "opencode-go", url: "https://opencode.ai/inference/go/openai/v1/responses",
        apiKey: "go-key", protocol: "responses", model: "gpt-6-luna",
      },
    });
  });

  it("keeps model ids containing slashes exactly as saved", async () => {
    const { config } = await resolveAiConfig(loaders({ provider: "openrouter", protocol: "chat", model: "meta-llama/llama-4:free" }, "or-key"));
    expect(config?.model).toBe("meta-llama/llama-4:free");
  });

  it("reports the provider without a config when the secret is missing", async () => {
    expect(await resolveAiConfig(loaders(row, null))).toEqual({ provider: "OpenCode Go", config: null });
    expect(await editorialAiStatus(loaders(row, null))).toEqual({ provider: "OpenCode Go", configured: false });
  });

  it("has no provider or config without a saved row, or with an invalid one", async () => {
    expect(await resolveAiConfig(loaders(null, "key"))).toEqual({ provider: null, config: null });
    expect(await resolveAiConfig(loaders({ provider: "nope", protocol: "chat", model: "x" }, "key"))).toEqual({ provider: null, config: null });
  });

  it("refuses a protocol the provider has no endpoint for", async () => {
    expect(await editorialAiStatus(loaders({ provider: "openrouter", protocol: "responses", model: "openai/gpt-4o" }, "or-key")))
      .toEqual({ provider: "OpenRouter", configured: false });
  });
});
