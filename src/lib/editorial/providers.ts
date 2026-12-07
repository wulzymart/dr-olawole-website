import type { SecretKey } from "@/lib/secrets-meta";

export const PROVIDER_IDS = ["opencode-zen", "opencode-go", "openrouter"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
export const PROTOCOLS = ["chat", "responses"] as const;
export type Protocol = (typeof PROTOCOLS)[number];
export type AiSelection = { provider: ProviderId; protocol: Protocol; model: string };
export type AiModel = { id: string; name: string; protocol: Protocol };

export const PROVIDERS: Record<ProviderId, {
  label: string;
  modelsUrl: string;
  secretKey: SecretKey;
  endpoints: Record<Protocol, string | null>;
}> = {
  "opencode-zen": {
    label: "OpenCode Zen (Console)",
    modelsUrl: "https://opencode.ai/inference/v1/models",
    secretKey: "opencode_zen_api_key",
    endpoints: {
      chat: "https://opencode.ai/inference/openai/v1/chat/completions",
      responses: "https://opencode.ai/inference/openai/v1/responses",
    },
  },
  "opencode-go": {
    label: "OpenCode Go",
    modelsUrl: "https://opencode.ai/inference/go/v1/models",
    secretKey: "opencode_go_api_key",
    endpoints: {
      chat: "https://opencode.ai/inference/go/openai/v1/chat/completions",
      responses: "https://opencode.ai/inference/go/openai/v1/responses",
    },
  },
  openrouter: {
    label: "OpenRouter",
    modelsUrl: "https://openrouter.ai/api/v1/models",
    secretKey: "openrouter_api_key",
    endpoints: {
      chat: "https://openrouter.ai/api/v1/chat/completions",
      responses: null,
    },
  },
};
