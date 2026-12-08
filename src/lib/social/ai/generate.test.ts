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
