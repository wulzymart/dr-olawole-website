import { apiError } from "@/lib/api/http";
import { ArticleError, articleUrl, seoWarnings, type ArticleErrorCode } from "@/lib/articles/service";
import type { posts } from "@/lib/db/schema";

type PostRow = typeof posts.$inferSelect;

type ArticleRow = Pick<
  PostRow,
  "id" | "slug" | "title" | "excerpt" | "status" | "published_at" | "tags" | "cover_media_id" | "seo_title" | "seo_description"
>;

/**
 * The public JSON for an article. The body itself is not included: clients
 * that edit an article already have it, and the list stays small.
 */
export function articleJson(article: ArticleRow) {
  return {
    id: article.id,
    slug: article.slug,
    title: article.title,
    excerpt: article.excerpt,
    status: article.status,
    publishedAt: article.published_at,
    url: articleUrl(article.slug),
    warnings: seoWarnings({
      title: article.title,
      excerpt: article.excerpt,
      tags: article.tags,
      cover_media_id: article.cover_media_id,
      seo_title: article.seo_title,
      seo_description: article.seo_description,
    }),
  };
}

const ARTICLE_ERROR_STATUS: Record<ArticleErrorCode, number> = {
  invalid_body: 400,
  body_too_long: 400,
  empty_publish: 400,
  cover_unavailable: 400,
  social_unavailable: 400,
  media_unavailable: 500,
  not_found: 404,
  save_failed: 500,
  slug_taken: 409,
};

const ARTICLE_ERROR_MESSAGES: Record<ArticleErrorCode, string> = {
  invalid_body: "Check the article body for an unsupported image, link or video.",
  body_too_long: "The article body is too long.",
  empty_publish: "Write something before publishing.",
  cover_unavailable: "Choose a completed cover image from the media library.",
  social_unavailable: "Choose a completed image for social sharing.",
  media_unavailable: "Could not check the article images.",
  not_found: "This article could not be found.",
  save_failed: "Could not save the article.",
  slug_taken: "That web address is taken. Edit it and try again.",
};

/** Maps a service failure onto the API's JSON error envelope. */
export function articleError(error: ArticleError): Response {
  return apiError(ARTICLE_ERROR_STATUS[error.code], "article_error", ARTICLE_ERROR_MESSAGES[error.code]);
}
