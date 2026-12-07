import { z } from "zod";
import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { apiError, apiJson } from "@/lib/api/http";
import { rateLimit } from "@/lib/api/rate-limit";
import { publishPost, StudioError } from "@/lib/social/posts";

export const dynamic = "force-dynamic";

const idSchema = z.uuid();
/** Publish actions are the expensive ones, so they get their own tight budget. */
const PUBLISH_LIMIT = 10;

/** Brings the post's pending targets forward so the worker publishes them now. */
export function POST(request: Request, context: RouteContext<"/api/v1/posts/[id]/publish">): Promise<Response> {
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

    try {
      await publishPost(id);
    } catch (error) {
      if (error instanceof StudioError) return apiError(error.status, "studio_error", error.message);
      throw error;
    }

    await audit({
      actor: `api:${ctx.prefix}`,
      action: "post.publish",
      resource: "post",
      resourceId: id,
      ip: ctx.ip,
    });
    return apiJson({ id });
  });
}
