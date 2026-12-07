import type { RpcId, RpcResponse } from "./types";

/** JSON-RPC 2.0 codes plus MCP's implementation-defined ones. */
export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;
/** MCP: the caller's key lacks the scope the operation needs. */
export const FORBIDDEN = -32003;

/** Builds a JSON-RPC error response; `data` is omitted when undefined. */
export function rpcError(id: RpcId, code: number, message: string, data?: unknown): RpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  };
}
