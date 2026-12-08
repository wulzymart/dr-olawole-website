import type { z } from "zod";
import type { ApiContext } from "@/lib/api/auth";
import type { Scope } from "@/lib/api/scopes";

/** JSON-RPC id. `null` is allowed; an absent id marks a notification. */
export type RpcId = string | number | null;

export type RpcError = {
  code: number;
  message: string;
  data?: unknown;
};

/** One JSON-RPC response. Notifications are answered with `null` instead. */
export type RpcResponse = {
  jsonrpc: "2.0";
  id: RpcId;
  result?: unknown;
  error?: RpcError;
};

/** A callable tool: arguments are validated by `input` and gated by `scope`. */
export type McpTool = {
  name: string;
  description: string;
  scope: Scope;
  input: z.ZodType;
  run(args: unknown, ctx: ApiContext): Promise<unknown>;
};

/** A read-only resource addressed by URI. */
export type McpResource = {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  /** The scope a caller needs to read it; omitted for public reference data. */
  scope?: Scope;
  read(ctx: ApiContext): Promise<unknown>;
};

export type McpPromptArgument = {
  name: string;
  description?: string;
  required?: boolean;
};

/** A prompt template that renders one user message from string arguments. */
export type McpPrompt = {
  name: string;
  description?: string;
  arguments?: McpPromptArgument[];
  get(args: Record<string, string>, ctx: ApiContext): Promise<string>;
};

/** Everything a JSON-RPC call may reach. */
export type McpDeps = {
  tools: McpTool[];
  resources: McpResource[];
  prompts: McpPrompt[];
  context: ApiContext;
};
