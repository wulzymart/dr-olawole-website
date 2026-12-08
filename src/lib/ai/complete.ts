import "server-only";
import { z } from "zod";
import { resolveAiConfig } from "@/lib/editorial/config";

export type CompleteMessage = { role: "system" | "user"; content: string };
export type CompleteRequest = {
  messages: CompleteMessage[];
  maxTokens?: number;
  sessionId?: string;
  userAgent?: string;
};
export type Complete = (request: CompleteRequest) => Promise<string>;

export class AiCompletionError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const chatResult = z.object({
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    message: z.object({ content: z.string(), refusal: z.null().optional() }),
  })).length(1),
});
const responsesResult = z.object({
  status: z.literal("completed"),
  output: z.array(z.object({
    type: z.string(),
    status: z.string().optional(),
    role: z.string().optional(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
  })),
});

function responseText(value: unknown, protocol: "chat" | "responses") {
  if (protocol === "chat") {
    const completion = chatResult.safeParse(value);
    return completion.success ? completion.data.choices[0].message.content : "";
  }
  const response = responsesResult.safeParse(value);
  if (!response.success) return "";
  const blocks = response.data.output
    .filter((item) => item.type === "message" && item.role === "assistant" && item.status === "completed")
    .flatMap((item) => item.content ?? []);
  if (blocks.some(({ type }) => type === "refusal")) return "";
  return blocks.filter(({ type }) => type === "output_text").map(({ text }) => text ?? "").join(" ");
}

export async function completeText(request: CompleteRequest): Promise<string> {
  const { config } = await resolveAiConfig();
  if (!config) throw new AiCompletionError("Editorial AI is not configured. Set it up in Settings → Publishing.", 503);

  const maxTokens = request.maxTokens ?? 2048;
  const payload = config.protocol === "chat"
    ? { model: config.model, messages: request.messages, max_tokens: maxTokens }
    : { model: config.model, input: request.messages, max_output_tokens: maxTokens, store: false };

  const headers = new Headers({ Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" });
  if (config.name === "opencode-go") {
    if (request.userAgent) headers.set("User-Agent", request.userAgent);
    if (request.sessionId) headers.set("x-opencode-session", request.sessionId);
  }

  const unavailable = "Could not get a suggestion from the editorial AI provider. Try again.";
  let response: Response;
  try {
    response = await fetch(config.url, {
      method: "POST",
      headers,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify(payload),
    });
  } catch {
    throw new AiCompletionError(unavailable, 502);
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 429) throw new AiCompletionError("The editorial AI provider has reached a request limit. Try again later.", 429);
    throw new AiCompletionError(unavailable, 502);
  }

  const value: unknown = await response.json().catch(() => null);
  return responseText(value, config.protocol).trim().replace(/\s+/gu, " ");
}
