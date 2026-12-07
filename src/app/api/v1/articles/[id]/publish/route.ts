import { z } from "zod";
import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { apiError, apiJson } from "@/lib/api/http";
import { ArticleError, getArticle, publishArticle } from "@/lib/articles/service";
import { toPlainText } from "@/lib/sanitize";
import { articleError } from "../../_serialize";

export const dynamic = "force-dynamic";

const idSchema = z.uuid();
const MEDIA = /<(?:img|iframe|video|source)\b[^>]*\bsrc="[^"]+"/;

/**
 * Mirrors the empty-body rule `saveArticle` applies on publish: media counts
 * as content, whitespace does not.
 */
function hasPublishableBody(html: string): boolean {
  return MEDIA.test(html) || Boolean(toPlainText(html).replace(/&nbsp;/gi, "").trim());
}

/** Publishes an article, stamping its first publication time. */
export function POST(request: Request, context: RouteContext<"/api/v1/articles/[id]/publish">): Promise<Response> {
  return withApiKey(request, "articles:write", async (ctx) => {
    const { id } = await context.params;
    if (!idSchema.safeParse(id).success) {
      return apiError(400, "invalid_request", "The article id must be a UUID.");
    }

    const article = await getArticle(id);
    if (!article) return apiError(404, "not_found", "Article not found.");
    if (!hasPublishableBody(article.content_html)) {
      return apiError(400, "article_error", "Write something before publishing.");
    }

    let published: { id: string; slug: string; url: string };
    try {
      published = await publishArticle(id);
    } catch (error) {
      if (error instanceof ArticleError) return articleError(error);
      throw error;
    }

    await audit({
      actor: `api:${ctx.prefix}`,
      action: "article.publish",
      resource: "article",
      resourceId: published.id,
      detail: { slug: published.slug },
      ip: ctx.ip,
    });
    return apiJson({ id: published.id, slug: published.slug, url: published.url });
  });
}
