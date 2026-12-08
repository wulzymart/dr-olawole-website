import { afterEach, expect, it, vi } from "vitest";
import { AiCompletionError, completeText } from "./complete";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/editorial/config", () => ({
  resolveAiConfig: async () => ({
    provider: "OpenCode Zen (Console)",
    config: { name: "opencode-zen", url: "https://ai.example/v1/chat/completions", apiKey: "fixture", protocol: "chat", model: "m1" },
  }),
}));

afterEach(() => vi.unstubAllGlobals());

it("sends an OpenAI-style chat request and returns the text", async () => {
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    expect(JSON.parse(String(init.body))).toMatchObject({ model: "m1", messages: [{ role: "user", content: "Hi" }] });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: " Hello " } }] });
  }));
  await expect(completeText({ messages: [{ role: "user", content: "Hi" }] })).resolves.toBe("Hello");
});

it("maps provider failures", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 429 })));
  await expect(completeText({ messages: [{ role: "user", content: "Hi" }] }))
    .rejects.toMatchObject({ status: 429 });
  await expect(completeText({ messages: [{ role: "user", content: "Hi" }] }))
    .rejects.toBeInstanceOf(AiCompletionError);
});
