import { withApiKey } from "@/lib/api/auth";
import { PARSE_ERROR, rpcError } from "@/lib/mcp/errors";
import { handleRpc } from "@/lib/mcp/rpc";
import type { McpPrompt, McpResource, McpTool } from "@/lib/mcp/types";

export const dynamic = "force-dynamic";

/** Studio registries. Task 13 fills them in; the protocol works empty. */
const tools: McpTool[] = [];
const resources: McpResource[] = [];
const prompts: McpPrompt[] = [];

const NO_STORE = { "Cache-Control": "no-store" } as const;
const ALLOW_POST = { Allow: "POST" } as const;

/** Handles one MCP JSON-RPC message over HTTP. */
export function POST(request: Request, _context: RouteContext<"/api/mcp">): Promise<Response> {
  return withApiKey(request, undefined, async (context) => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json(rpcError(null, PARSE_ERROR, "Parse error"), { headers: NO_STORE });
    }

    const response = await handleRpc(body, { tools, resources, prompts, context });
    if (!response) return new Response(null, { status: 202, headers: NO_STORE });
    return Response.json(response, { headers: NO_STORE });
  });
}

/** The server is stateless, so there is no SSE stream to open. */
export function GET(_request: Request, _context: RouteContext<"/api/mcp">): Response {
  return new Response(null, { status: 405, headers: ALLOW_POST });
}

/** The server keeps no session to delete. */
export function DELETE(_request: Request, _context: RouteContext<"/api/mcp">): Response {
  return new Response(null, { status: 405, headers: ALLOW_POST });
}
