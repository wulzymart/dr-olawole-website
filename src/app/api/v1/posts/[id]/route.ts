import { z } from "zod";
import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { apiError, apiJson, readJson } from "@/lib/api/http";
import { postPatchInput } from "@/lib/social/inputs";
import { cancelPost, getPost, StudioError, updatePost } from "@/lib/social/posts";
import { postWithTargetsJson } from "../_serialize";

export const dynamic = "force-dynamic";

const idSchema = z.uuid();

function badId(): Response {
  return apiError(400, "invalid_request", "The post id must be a UUID.");
}

/** Turns a service failure into its envelope; anything else keeps bubbling. */
function studioError(error: unknown): Response | null {
  return error instanceof StudioError ? apiError(error.status, "studio_error", error.message) : null;
}

/** One post with its targets and media. */
export function GET(request: Request, context: RouteContext<"/api/v1/posts/[id]">): Promise<Response> {
  return withApiKey(request, "posts:read", async () => {
    const { id } = await context.params;
    if (!idSchema.safeParse(id).success) return badId();

    const post = await getPost(id);
    if (!post) return apiError(404, "not_found", "Post not found.");
    return apiJson({ post: postWithTargetsJson(post) });
  });
}

/** Edits a post. Refused with 409 once a target is published or publishing. */
export function PATCH(request: Request, context: RouteContext<"/api/v1/posts/[id]">): Promise<Response> {
  return withApiKey(request, "posts:write", async (ctx) => {
    const { id } = await context.params;
    if (!idSchema.safeParse(id).success) return badId();

    const patch = await readJson(request, postPatchInput);
    try {
      await updatePost(id, patch);
    } catch (error) {
      const mapped = studioError(error);
      if (mapped) return mapped;
      throw error;
    }

    await audit({
      actor: `api:${ctx.prefix}`,
      action: "post.update",
      resource: "post",
      resourceId: id,
      detail: { fields: Object.keys(patch) },
      ip: ctx.ip,
    });
    return apiJson({ id });
  });
}

/** Cancels the post's queued targets. Published and publishing targets stay. */
export function DELETE(request: Request, context: RouteContext<"/api/v1/posts/[id]">): Promise<Response> {
  return withApiKey(request, "posts:write", async (ctx) => {
    const { id } = await context.params;
    if (!idSchema.safeParse(id).success) return badId();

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
