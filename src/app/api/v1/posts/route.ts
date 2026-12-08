import { z } from "zod";
import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { apiError, apiJson, readJson } from "@/lib/api/http";
import { postInput } from "@/lib/social/inputs";
import { createPost, listPosts, StudioError, type PostFilters } from "@/lib/social/posts";
import { PLATFORMS, POST_STATUSES } from "@/lib/social/types";
import { postJson } from "./_serialize";

export const dynamic = "force-dynamic";

/** The `Idempotency-Key` header is stored whole, so it is bounded like the column's callers expect. */
const IDEMPOTENCY_KEY_MAX = 255;

const listQuery = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  status: z.enum(POST_STATUSES).optional(),
  platform: z.enum(PLATFORMS).optional(),
  unscheduled: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
});

/** Lists posts, optionally filtered by range, status, platform or unscheduled. */
export function GET(request: Request, _context: RouteContext<"/api/v1/posts">): Promise<Response> {
  return withApiKey(request, "posts:read", async () => {
    const query = listQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) {
      return apiError(400, "invalid_request", "Check the filters.", query.error.issues);
    }

    const filters: PostFilters = {};
    if (query.data.from) filters.from = query.data.from;
    if (query.data.to) filters.to = query.data.to;
    if (query.data.status) filters.status = query.data.status;
    if (query.data.platform) filters.platform = query.data.platform;
    if (query.data.unscheduled !== undefined) filters.unscheduled = query.data.unscheduled;

    const posts = await listPosts(filters);
    return apiJson({ posts: posts.map(postJson) });
  });
}

/**
 * Creates a draft or scheduled post. Replaying the request with the same
 * `Idempotency-Key` returns the post the first request created.
 */
export function POST(request: Request, _context: RouteContext<"/api/v1/posts">): Promise<Response> {
  return withApiKey(request, "posts:write", async (ctx) => {
    const input = await readJson(request, postInput);
    const idempotencyKey = request.headers.get("idempotency-key")?.trim() || undefined;
    if (idempotencyKey && idempotencyKey.length > IDEMPOTENCY_KEY_MAX) {
      return apiError(400, "invalid_request", `Idempotency-Key must be ${IDEMPOTENCY_KEY_MAX} characters or fewer.`);
    }

    let id: string;
    try {
      ({ id } = await createPost(input, "api", { idempotencyKey }));
    } catch (error) {
      // Account resolution reports a client mistake as a StudioError.
      if (error instanceof StudioError) return apiError(error.status, "invalid_request", error.message);
      throw error;
    }

    await audit({
      actor: `api:${ctx.prefix}`,
      action: "post.create",
      resource: "post",
      resourceId: id,
      detail: { targets: input.targets.length, scheduled: input.scheduledAt !== null },
      ip: ctx.ip,
    });
    return apiJson({ id }, { status: 201 });
  });
}
