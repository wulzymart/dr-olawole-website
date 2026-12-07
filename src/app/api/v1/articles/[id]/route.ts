import { z } from "zod";
import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { articleInput, articlePatchInput, fromArticleRow, toEditorInput } from "@/lib/api/article-input";
import { apiError, apiJson, readJson } from "@/lib/api/http";
import {
  ArticleError,
  articleEditorInput,
  articleUrl,
  deleteArticle,
  getArticle,
  saveArticle,
  seoWarnings,
} from "@/lib/articles/service";
import { articleError, articleJson } from "../_serialize";

export const dynamic = "force-dynamic";

const idSchema = z.uuid();

function badId(): Response {
  return apiError(400, "invalid_request", "The article id must be a UUID.");
}

/** One article, without its body. */
export function GET(request: Request, context: RouteContext<"/api/v1/articles/[id]">): Promise<Response> {
  return withApiKey(request, "articles:read", async () => {
    const { id } = await context.params;
    if (!idSchema.safeParse(id).success) return badId();

    const article = await getArticle(id);
    if (!article) return apiError(404, "not_found", "Article not found.");
    return apiJson({ article: articleJson(article) });
  });
}

/** Applies a partial document to an existing article. */
export function PATCH(request: Request, context: RouteContext<"/api/v1/articles/[id]">): Promise<Response> {
  return withApiKey(request, "articles:write", async (ctx) => {
    const { id } = await context.params;
    if (!idSchema.safeParse(id).success) return badId();

    const patch = await readJson(request, articlePatchInput);
    const article = await getArticle(id);
    if (!article) return apiError(404, "not_found", "Article not found.");

    const input = articleInput.parse({ ...fromArticleRow(article), ...patch });
    const editor = articleEditorInput.safeParse({ ...toEditorInput(input), id });
    if (!editor.success) {
      return apiError(400, "invalid_request", "Check the request body.", editor.error.issues);
    }

    let saved: { id: string; slug: string };
    try {
      saved = await saveArticle(editor.data);
    } catch (error) {
      if (error instanceof ArticleError) return articleError(error);
      throw error;
    }

    await audit({
      actor: `api:${ctx.prefix}`,
      action: "article.update",
      resource: "article",
      resourceId: id,
      detail: { status: editor.data.status },
      ip: ctx.ip,
    });
    return apiJson({
      id: saved.id,
      slug: saved.slug,
      url: articleUrl(saved.slug),
      warnings: seoWarnings(editor.data),
    });
  });
}

/** Deletes an article. */
export function DELETE(request: Request, context: RouteContext<"/api/v1/articles/[id]">): Promise<Response> {
  return withApiKey(request, "articles:write", async (ctx) => {
    const { id } = await context.params;
    if (!idSchema.safeParse(id).success) return badId();

    try {
      await deleteArticle(id);
    } catch (error) {
      if (error instanceof ArticleError) return articleError(error);
      throw error;
    }

    await audit({
      actor: `api:${ctx.prefix}`,
      action: "article.delete",
      resource: "article",
      resourceId: id,
      ip: ctx.ip,
    });
    return apiJson({ id });
  });
}
