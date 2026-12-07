import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { articleInput, toEditorInput } from "@/lib/api/article-input";
import { apiError, apiJson, readJson } from "@/lib/api/http";
import {
  ArticleError,
  articleEditorInput,
  articleUrl,
  listArticles,
  saveArticle,
  seoWarnings,
} from "@/lib/articles/service";
import { articleError, articleJson } from "./_serialize";

export const dynamic = "force-dynamic";

/** Lists every article, newest edit first, with its public URL and SEO warnings. */
export function GET(request: Request, _context: RouteContext<"/api/v1/articles">): Promise<Response> {
  return withApiKey(request, "articles:read", async () => {
    const articles = await listArticles();
    return apiJson({ articles: articles.map(articleJson) });
  });
}

/** Creates a draft or published article from a camelCase document. */
export function POST(request: Request, _context: RouteContext<"/api/v1/articles">): Promise<Response> {
  return withApiKey(request, "articles:write", async (ctx) => {
    const input = await readJson(request, articleInput);
    const editor = articleEditorInput.safeParse(toEditorInput(input));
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
      action: "article.create",
      resource: "article",
      resourceId: saved.id,
      detail: { status: editor.data.status },
      ip: ctx.ip,
    });
    return apiJson({
      id: saved.id,
      slug: saved.slug,
      url: articleUrl(saved.slug),
      warnings: seoWarnings(editor.data),
    }, { status: 201 });
  });
}
