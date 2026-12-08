import { z } from "zod";
import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { apiError, apiJson, readJson } from "@/lib/api/http";
import { createIdea, IDEA_STATUSES, ideaInput, ideaJson, listIdeas } from "@/lib/social/ideas";

export const dynamic = "force-dynamic";

const listQuery = z.object({
  status: z.enum(IDEA_STATUSES).optional(),
});

/** Lists the idea backlog, optionally only one status. */
export function GET(request: Request, _context: RouteContext<"/api/v1/ideas">): Promise<Response> {
  return withApiKey(request, "ideas:read", async () => {
    const query = listQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) {
      return apiError(400, "invalid_request", "Check the filters.", query.error.issues);
    }

    const ideas = await listIdeas(query.data.status);
    return apiJson({ ideas: ideas.map(ideaJson) });
  });
}

/** Captures one idea in the backlog. */
export function POST(request: Request, _context: RouteContext<"/api/v1/ideas">): Promise<Response> {
  return withApiKey(request, "ideas:write", async (ctx) => {
    const input = await readJson(request, ideaInput);
    const { id } = await createIdea(input);

    await audit({
      actor: `api:${ctx.prefix}`,
      action: "idea.create",
      resource: "idea",
      resourceId: id,
      detail: { platforms: input.platforms.length },
      ip: ctx.ip,
    });
    return apiJson({ id }, { status: 201 });
  });
}
