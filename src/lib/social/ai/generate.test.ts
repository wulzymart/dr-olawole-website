import { expect, it, vi } from "vitest";
import type { CompleteRequest } from "@/lib/ai/complete";
import { AiCompletionError } from "@/lib/ai/complete";
import { AiReplyError } from "./contracts";
import { generateSocialAi, promptFor } from "./generate";

vi.mock("server-only", () => ({}));

it("puts the platform limit in the prompt and parses the reply", async () => {
  const complete = vi.fn(async (_request: CompleteRequest) => "```json\n{\"hooks\":[\"one\",\"two\",\"three\"]}\n```");
  await expect(generateSocialAi({ action: "hooks", text: "sleep tips", platform: "x" }, complete))
    .resolves.toEqual({ hooks: ["one", "two", "three"] });
  const request = complete.mock.calls[0][0];
  expect(request.messages.at(-1)!.content).toContain("280");
  expect(request.messages.at(-1)!.content).toContain("sleep tips");
});

it("describes the output contract in every prompt", () => {
  const request = promptFor({ action: "thread", text: "A long idea" });
  expect(request.messages.at(-1)!.content).toContain("parts");
});

it("puts the article, its text and the connected platforms in the repurpose prompt", () => {
  const request = promptFor({
    action: "repurpose",
    articleId: "11111111-1111-4111-8111-111111111111",
    title: "Sleep and blood pressure",
    text: "Short nights raise it.",
    platforms: ["x", "linkedin"],
  });
  const prompt = request.messages.at(-1)!.content;
  expect(prompt).toContain("Sleep and blood pressure");
  expect(prompt).toContain("Short nights raise it.");
  expect(prompt).toContain("X (text limit 280 characters)");
  expect(prompt).toContain("LinkedIn (text limit 3000 characters)");
  expect(prompt).toContain("supported kinds: post, thread");
});

it("puts the post text in the expand prompt", () => {
  const request = promptFor({
    action: "expand",
    postId: "11111111-1111-4111-8111-111111111111",
    text: "Short nights raise blood pressure.",
  });
  expect(request.messages.at(-1)!.content).toContain("Short nights raise blood pressure.");
});

it("gives expand enough tokens for a long article", () => {
  const request = promptFor({ action: "expand", postId: crypto.randomUUID(), text: "x" });
  expect(request.maxTokens).toBeGreaterThanOrEqual(4000);
});

it("makes one attempt and lets provider errors through", async () => {
  const complete = vi.fn(async (_request: CompleteRequest): Promise<string> => {
    throw new AiCompletionError("The provider is down.", 502);
  });
  await expect(generateSocialAi({ action: "caption", text: "sleep tips", platform: "x" }, complete))
    .rejects.toBeInstanceOf(AiCompletionError);
  expect(complete).toHaveBeenCalledTimes(1);
});

it("rejects an off-contract reply", async () => {
  const complete = vi.fn(async (_request: CompleteRequest) => "{\"caption\":3}");
  await expect(generateSocialAi({ action: "caption", text: "sleep tips", platform: "x" }, complete))
    .rejects.toBeInstanceOf(AiReplyError);
});
