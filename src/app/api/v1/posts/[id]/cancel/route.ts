import { z } from "zod";
import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { apiError, apiJson } from "@/lib/api/http";
import { rateLimit } from "@/lib/api/rate-limit";
import { cancelPost, getPost } from "@/lib/social/posts";

export const dynamic = "force-dynamic";

const idSchema = z.uuid();
/** Shares the publish budget: both move targets through the worker. */
const PUBLISH_LIMIT = 10;

/** Cancels the post's queued targets. Published and publishing targets stay. */
export function POST(request: Request, context: RouteContext<"/api/v1/posts/[id]/cancel">): Promise<Response> {
  return withApiKey(request, "posts:write", async (ctx) => {
    const { id } = await context.params;
    if (!idSchema.safeParse(id).success) {
      return apiError(400, "invalid_request", "The post id must be a UUID.");
    }

    const limit = rateLimit(`publish:${ctx.keyId}`, PUBLISH_LIMIT);
    if (!limit.ok) {
      const response = apiError(429, "rate_limited", "Too many publish requests.", { retryAfter: limit.retryAfter });
      response.headers.set("Retry-After", String(limit.retryAfter));
      return response;
    }

    const post = await getPost(id);
    if (!post) return apiError(404, "not_found", "Post not found.");

    await cancelPost(id);
    await audit({
      actor: `api:${ctx.prefix}`,
      action: "post.cancel",
      resource: "post",
      resourceId: id,
      ip: ctx.ip,
    });
    return apiJson({ id });
  });
}
