import "server-only";
import { revalidatePath } from "next/cache";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { postgresCode } from "@/lib/db/errors";
import { posts } from "@/lib/db/schema";
import { readingMinutes, slugify } from "@/lib/utils";
import { sanitizeRich, toPlainText } from "@/lib/sanitize";
import { readArticleDocument, renderArticleDocument } from "@/lib/article-content";
import { isArticleImageUrl } from "@/lib/article-urls";
import { getEditorialMedia } from "@/lib/media/storage";

type PostRow = typeof posts.$inferSelect;

const articleImageInput = z.string().trim().max(600)
  .refine((value) => !value || isArticleImageUrl(value), "Enter an HTTPS image link or choose an image from the library.")
  .nullish();

export const articleEditorInput = z.object({
  id: z.uuid().optional(),
  title: z.string().trim().min(3, "Give the article a title").max(160),
  slug: z.string().trim().max(90).optional(),
  excerpt: z.string().trim().max(300),
  cover_url: articleImageInput,
  cover_media_id: z.uuid().nullish(),
  cover_alt: z.string().trim().max(200).nullable(),
  content_html: z.string().max(400_000).default(""),
  content_json: z.unknown(),
  category: z.string().trim().max(60).nullable(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12),
  seo_title: z.string().trim().max(120).nullable(),
  seo_description: z.string().trim().max(300).nullable(),
  og_title: z.string().trim().max(120).nullish(),
  og_description: z.string().trim().max(300).nullish(),
  og_image_url: articleImageInput,
  status: z.enum(["draft", "published"]),
});

export type ArticleEditorInput = z.infer<typeof articleEditorInput>;

export type ArticleErrorCode =
  | "invalid_body"
  | "body_too_long"
  | "empty_publish"
  | "cover_unavailable"
  | "social_unavailable"
  | "media_unavailable"
  | "not_found"
  | "save_failed"
  | "slug_taken";

/** A save failure with a stable code, so callers own the user-facing wording. */
export class ArticleError extends Error {
  constructor(readonly code: ArticleErrorCode) {
    super(code);
    this.name = "ArticleError";
  }
}

const articleSummaryColumns = {
  id: posts.id,
  slug: posts.slug,
  title: posts.title,
  excerpt: posts.excerpt,
  cover_url: posts.cover_url,
  cover_media_id: posts.cover_media_id,
  cover_alt: posts.cover_alt,
  status: posts.status,
  category: posts.category,
  tags: posts.tags,
  seo_title: posts.seo_title,
  seo_description: posts.seo_description,
  reading_minutes: posts.reading_minutes,
  published_at: posts.published_at,
  created_at: posts.created_at,
  updated_at: posts.updated_at,
};

export type ArticleSummary = Pick<PostRow, keyof typeof articleSummaryColumns>;

export function articleUrl(slug: string) {
  return `/articles/${slug}`;
}

type SeoInput = {
  title: string;
  excerpt: string;
  tags: string[];
  cover_media_id?: string | null;
  seo_title?: string | null;
  seo_description?: string | null;
};

/** Advisory only: the editor shows these but never blocks a save. */
export function seoWarnings(input: SeoInput): string[] {
  const warnings: string[] = [];
  if (input.title.length > 60) warnings.push(`Title is ${input.title.length} characters; search results cut around 60.`);
  if (!input.excerpt.trim()) warnings.push("Add an excerpt.");
  if (input.tags.length === 0) warnings.push("Add at least one tag.");
  if (!input.cover_media_id) warnings.push("Add a cover image.");
  if (input.seo_title && input.seo_title.length > 60) {
    warnings.push(`SEO title is ${input.seo_title.length} characters; search results cut around 60.`);
  }
  if (input.seo_description && input.seo_description.length > 160) {
    warnings.push(`SEO description is ${input.seo_description.length} characters; search results cut around 160.`);
  }
  return warnings;
}

function revalidateArticle(id: string, slug: string) {
  revalidatePath("/dashboard/articles");
  revalidatePath(`/dashboard/articles/${id}/preview`);
  revalidatePath("/articles");
  revalidatePath(`/articles/${slug}`);
  revalidatePath("/");
}

/** Creates or updates an article from the dashboard editor input. */
export async function saveArticle(d: ArticleEditorInput): Promise<{ id: string; slug: string }> {
  let document: ReturnType<typeof readArticleDocument>;
  let html: string;
  try {
    document = readArticleDocument(d.content_json);
    html = sanitizeRich(document ? renderArticleDocument(document) : d.content_html);
  } catch {
    throw new ArticleError("invalid_body");
  }
  if (html.length > 400_000) throw new ArticleError("body_too_long");

  const hasMedia = /<(?:img|iframe|video|source)\b[^>]*\bsrc="[^"]+"/.test(html);
  if (d.status === "published" && !hasMedia && !toPlainText(html).replace(/&nbsp;/gi, "").trim()) {
    throw new ArticleError("empty_publish");
  }

  const mediaId = (url: string | null | undefined) => {
    if (!url?.startsWith("/")) return undefined;
    return new URL(url, "https://local.invalid").pathname.match(/^\/media\/([^/]+)\/?$/)?.[1];
  };
  const coverId = d.cover_media_id ?? mediaId(d.cover_url);
  const socialId = mediaId(d.og_image_url);
  let coverItem;
  let socialItem;
  try {
    if (coverId) {
      coverItem = await getEditorialMedia(coverId, "image");
      if (!coverItem) throw new ArticleError("cover_unavailable");
    }
    if (socialId) {
      socialItem = coverItem?.id === socialId ? coverItem : await getEditorialMedia(socialId, "image");
      if (!socialItem) throw new ArticleError("social_unavailable");
    }
  } catch (error) {
    if (error instanceof ArticleError) throw error;
    throw new ArticleError("media_unavailable");
  }

  const row = {
    title: d.title,
    excerpt: d.excerpt,
    cover_url: coverItem?.url ?? (d.cover_url || null),
    cover_media_id: coverItem?.id ?? null,
    cover_alt: d.cover_alt || null,
    content_html: html,
    content_json: document?.toJSON() ?? null,
    category: d.category || null,
    tags: d.tags,
    seo_title: d.seo_title || null,
    seo_description: d.seo_description || null,
    og_title: d.og_title || null,
    og_description: d.og_description || null,
    og_image_url: socialItem?.url ?? (d.og_image_url || null),
    status: d.status,
    reading_minutes: readingMinutes(html),
  };

  const publishedAt = d.status === "published" ? sql`now()` : null;
  if (d.id) {
    try {
      const [saved] = await getDb().update(posts).set({
        ...row,
        published_at: d.status === "published" ? sql`coalesce(${posts.published_at}, now())` : null,
      }).where(eq(posts.id, d.id)).returning({ slug: posts.slug });
      if (!saved) throw new ArticleError("not_found");
      return { id: d.id, slug: saved.slug };
    } catch (error) {
      if (error instanceof ArticleError) throw error;
      throw new ArticleError("save_failed");
    }
  }

  let id: string | undefined;
  let slug = "";
  const base = slugify(d.slug || d.title) || "article";
  for (let i = 0; i < 6 && !id; i++) {
    slug = i === 0 ? base : `${base}-${i + 1}`;
    try {
      const [created] = await getDb().insert(posts).values({ ...row, slug, published_at: publishedAt }).returning({ id: posts.id });
      id = created.id;
    } catch (error) {
      if (postgresCode(error) !== "23505") throw new ArticleError("save_failed");
    }
  }
  if (!id) throw new ArticleError("slug_taken");
  return { id, slug };
}

/** Publishes an existing article, stamping the first publication time only. */
export async function publishArticle(id: string): Promise<{ id: string; slug: string; url: string }> {
  let saved: { id: string; slug: string } | undefined;
  try {
    [saved] = await getDb().update(posts)
      .set({ status: "published", published_at: sql`coalesce(${posts.published_at}, now())` })
      .where(eq(posts.id, id))
      .returning({ id: posts.id, slug: posts.slug });
  } catch {
    throw new ArticleError("save_failed");
  }
  if (!saved) throw new ArticleError("not_found");
  revalidateArticle(saved.id, saved.slug);
  return { ...saved, url: articleUrl(saved.slug) };
}

export async function deleteArticle(id: string): Promise<void> {
  let deleted: { slug: string } | undefined;
  try {
    [deleted] = await getDb().delete(posts).where(eq(posts.id, id)).returning({ slug: posts.slug });
  } catch {
    throw new ArticleError("save_failed");
  }
  if (!deleted) throw new ArticleError("not_found");
  revalidateArticle(id, deleted.slug);
}

export async function listArticles(): Promise<ArticleSummary[]> {
  return getDb().select(articleSummaryColumns).from(posts).orderBy(desc(posts.updated_at));
}

export async function getArticle(id: string): Promise<PostRow | null> {
  const [article] = await getDb().select().from(posts).where(eq(posts.id, id));
  return article ?? null;
}
