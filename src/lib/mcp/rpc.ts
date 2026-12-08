import "server-only";
import { z } from "zod";
import {
  FORBIDDEN,
  INTERNAL_ERROR,
  INVALID_PARAMS,
  INVALID_REQUEST,
  METHOD_NOT_FOUND,
  rpcError,
} from "./errors";
import type { McpDeps, McpPrompt, McpResource, McpTool, RpcId, RpcResponse } from "./types";

/** The MCP revision this server speaks. */
export const PROTOCOL_VERSION = "2025-06-18";

const SERVER_INFO = { name: "dr-olawole-studio", version: "0.1.0" } as const;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The id an error response should echo, or null when it cannot be trusted. */
function envelopeId(request: unknown): RpcId {
  if (!isObject(request)) return null;
  const { id } = request;
  return typeof id === "string" || typeof id === "number" || id === null ? id : null;
}

function rpcResult(id: RpcId, result: unknown): RpcResponse {
  return { jsonrpc: "2.0", id, result };
}

/** Text content for a tool/resource result: strings verbatim, everything else as JSON. */
function textOf(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toolJson(tool: McpTool) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: z.toJSONSchema(tool.input, { io: "input" }),
  };
}

function resourceJson(resource: McpResource) {
  return {
    uri: resource.uri,
    name: resource.name,
    ...(resource.description === undefined ? {} : { description: resource.description }),
    ...(resource.mimeType === undefined ? {} : { mimeType: resource.mimeType }),
  };
}

function promptJson(prompt: McpPrompt) {
  return {
    name: prompt.name,
    ...(prompt.description === undefined ? {} : { description: prompt.description }),
    ...(prompt.arguments === undefined ? {} : { arguments: prompt.arguments }),
  };
}

async function callTool(id: RpcId, params: JsonObject, deps: McpDeps): Promise<RpcResponse> {
  const { name } = params;
  if (typeof name !== "string") return rpcError(id, INVALID_PARAMS, "Invalid params", { name: "Expected a tool name." });

  const tool = deps.tools.find((candidate) => candidate.name === name);
  if (!tool) return rpcError(id, INVALID_PARAMS, "Invalid params", { name: `Unknown tool: ${name}` });

  if (!deps.context.scopes.includes(tool.scope)) {
    return rpcError(id, FORBIDDEN, "forbidden", { scope: tool.scope });
  }

  const parsed = tool.input.safeParse(params.arguments ?? {});
  if (!parsed.success) return rpcError(id, INVALID_PARAMS, "Invalid params", parsed.error.issues);

  try {
    const result = await tool.run(parsed.data, deps.context);
    return rpcResult(id, { content: [{ type: "text", text: textOf(result) }] });
  } catch (error) {
    // Tool failures are reported in the result; only protocol failures are JSON-RPC errors.
    return rpcResult(id, { content: [{ type: "text", text: messageOf(error) }], isError: true });
  }
}

async function readResource(id: RpcId, params: JsonObject, deps: McpDeps): Promise<RpcResponse> {
  const { uri } = params;
  if (typeof uri !== "string") return rpcError(id, INVALID_PARAMS, "Invalid params", { uri: "Expected a resource URI." });

  const resource = deps.resources.find((candidate) => candidate.uri === uri);
  if (!resource) return rpcError(id, INVALID_PARAMS, "Invalid params", { uri: `Unknown resource: ${uri}` });

  if (resource.scope && !deps.context.scopes.includes(resource.scope)) {
    return rpcError(id, FORBIDDEN, "forbidden", { scope: resource.scope });
  }

  const value = await resource.read(deps.context);
  return rpcResult(id, {
    contents: [{
      uri: resource.uri,
      mimeType: resource.mimeType ?? "application/json",
      text: textOf(value),
    }],
  });
}

async function getPrompt(id: RpcId, params: JsonObject, deps: McpDeps): Promise<RpcResponse> {
  const { name, arguments: rawArguments } = params;
  if (typeof name !== "string") return rpcError(id, INVALID_PARAMS, "Invalid params", { name: "Expected a prompt name." });

  const prompt = deps.prompts.find((candidate) => candidate.name === name);
  if (!prompt) return rpcError(id, INVALID_PARAMS, "Invalid params", { name: `Unknown prompt: ${name}` });

  const args = rawArguments ?? {};
  if (!isObject(args) || Object.values(args).some((value) => typeof value !== "string")) {
    return rpcError(id, INVALID_PARAMS, "Invalid params", { arguments: "Expected string arguments." });
  }

  const missing = (prompt.arguments ?? [])
    .filter((argument) => argument.required && !(argument.name in args))
    .map((argument) => argument.name);
  if (missing.length > 0) {
    return rpcError(id, INVALID_PARAMS, "Invalid params", { arguments: `Missing required: ${missing.join(", ")}` });
  }

  const text = await prompt.get(args as Record<string, string>, deps.context);
  return rpcResult(id, {
    ...(prompt.description === undefined ? {} : { description: prompt.description }),
    messages: [{ role: "user", content: { type: "text", text } }],
  });
}

/**
 * Handles one MCP JSON-RPC message. Returns the response to send, or `null`
 * for notifications (MCP messages without an id).
 */
export async function handleRpc(request: unknown, deps: McpDeps): Promise<RpcResponse | null> {
  if (!isObject(request) || request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    return rpcError(envelopeId(request), INVALID_REQUEST, "Invalid Request");
  }

  const { id, method } = request;
  if (id !== undefined && id !== null && typeof id !== "string" && typeof id !== "number") {
    return rpcError(null, INVALID_REQUEST, "Invalid Request");
  }
  // Notifications are one-way: no id, no response.
  if (id === undefined) return null;

  const rawParams = request.params;
  if (rawParams !== undefined && !isObject(rawParams)) {
    return rpcError(id, INVALID_PARAMS, "Invalid params");
  }
  const params = rawParams ?? {};

  try {
    switch (method) {
      case "initialize":
        return rpcResult(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo: SERVER_INFO,
        });
      case "ping":
        return rpcResult(id, {});
      case "tools/list":
        // A key only sees what it could call: hiding a tool is the first half
        // of the same scope check tools/call enforces.
        return rpcResult(id, {
          tools: deps.tools
            .filter((tool) => deps.context.scopes.includes(tool.scope))
            .map(toolJson),
        });
      case "tools/call":
        return await callTool(id, params, deps);
      case "resources/list":
        // Like tools/list: a key only sees what it could actually read.
        return rpcResult(id, {
          resources: deps.resources
            .filter((resource) => !resource.scope || deps.context.scopes.includes(resource.scope))
            .map(resourceJson),
        });
      case "resources/read":
        return await readResource(id, params, deps);
      case "prompts/list":
        return rpcResult(id, { prompts: deps.prompts.map(promptJson) });
      case "prompts/get":
        return await getPrompt(id, params, deps);
      default:
        return rpcError(id, METHOD_NOT_FOUND, "Method not found");
    }
  } catch {
    return rpcError(id, INTERNAL_ERROR, "Internal error");
  }
}
