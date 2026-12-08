import { z } from "zod";
import type { ArticleEditorInput } from "@/lib/articles/service";

/**
 * The article fields the REST API accepts, before defaults. `articleInput`
 * fills in the document defaults; `articlePatchInput` keeps them all optional
 * so a patch never resets a field the client did not send.
 */
const articleFields = {
  title: z.string().trim().min(1, "Give the article a title").max(160),
  slug: z.string().trim().max(90),
  excerpt: z.string().trim().max(300),
  contentHtml: z.string().max(400_000),
  contentJson: z.unknown(),
  coverMediaId: z.uuid(),
  coverUrl: z.string().trim().max(600),
  coverAlt: z.string().trim().max(200),
  category: z.string().trim().max(60),
  tags: z.array(z.string().trim().min(1).max(40)).max(12),
  seoTitle: z.string().trim().max(120),
  seoDescription: z.string().trim().max(300),
  ogTitle: z.string().trim().max(120),
  ogDescription: z.string().trim().max(300),
  ogImageUrl: z.string().trim().max(600),
  status: z.enum(["draft", "published"]),
};

/**
 * The camelCase article document the REST API accepts. Bounds mirror the
 * dashboard editor (`articleEditorInput`); the title itself only has to be
 * present here because the editor schema is the one that enforces its
 * 3-character minimum when the route maps this input.
 */
export const articleInput = z.object({
  ...articleFields,
  slug: articleFields.slug.optional(),
  excerpt: articleFields.excerpt.default(""),
  contentHtml: articleFields.contentHtml.default(""),
  contentJson: articleFields.contentJson.optional(),
  coverMediaId: articleFields.coverMediaId.optional(),
  coverUrl: articleFields.coverUrl.nullish(),
  coverAlt: articleFields.coverAlt.nullish(),
  category: articleFields.category.nullish(),
  tags: articleFields.tags.default([]),
  seoTitle: articleFields.seoTitle.nullish(),
  seoDescription: articleFields.seoDescription.nullish(),
  ogTitle: articleFields.ogTitle.nullish(),
  ogDescription: articleFields.ogDescription.nullish(),
  ogImageUrl: articleFields.ogImageUrl.nullish(),
  status: articleFields.status.default("draft"),
});

/** Every field optional and no defaults, so a patch only changes what it names. */
export const articlePatchInput = z.object(articleFields).partial();

export type ArticleInput = z.infer<typeof articleInput>;
export type ArticlePatchInput = z.infer<typeof articlePatchInput>;

/** The stored columns the API document is built from. */
type ArticleRow = {
  slug: string;
  title: string;
  excerpt: string;
  content_html: string;
  content_json: unknown;
  cover_media_id: string | null;
  cover_url?: string | null;
  cover_alt: string | null;
  category: string | null;
  tags: string[];
  seo_title: string | null;
  seo_description: string | null;
  og_title: string | null;
  og_description: string | null;
  og_image_url: string | null;
  status: "draft" | "published";
};

/** Maps a stored article row back onto the API shape so a patch can merge over it. */
export function fromArticleRow(row: ArticleRow): ArticleInput {
  return {
    title: row.title,
    slug: row.slug,
    excerpt: row.excerpt,
    contentHtml: row.content_html,
    contentJson: row.content_json ?? undefined,
    coverMediaId: row.cover_media_id ?? undefined,
    coverUrl: row.cover_url ?? undefined,
    coverAlt: row.cover_alt,
    category: row.category,
    tags: row.tags,
    seoTitle: row.seo_title,
    seoDescription: row.seo_description,
    ogTitle: row.og_title,
    ogDescription: row.og_description,
    ogImageUrl: row.og_image_url,
    status: row.status,
  };
}

/**
 * Merges a patch over the stored API document, keeping exactly one content
 * representation. The editor renders `contentJson` in preference to
 * `contentHtml`, so a patched HTML body drops the stored JSON document; a
 * patched JSON document wins on its own; an untouched body keeps what was
 * stored.
 */
export function mergeArticlePatch(stored: ArticleInput, patch: ArticlePatchInput): ArticleInput {
  const merged = { ...stored, ...patch };
  if (patch.contentHtml !== undefined && patch.contentJson === undefined) {
    return { ...merged, contentJson: null };
  }
  return merged;
}

/**
 * Maps the API document onto the editor's snake_case shape. `id` stays absent:
 * the route that updates an article adds it from the path. A cover chosen from
 * the media library wins in `saveArticle`, but an external cover URL survives
 * a patch that does not touch either cover field.
 */
export function toEditorInput(input: ArticleInput): ArticleEditorInput {
  return {
    title: input.title,
    slug: input.slug,
    excerpt: input.excerpt,
    cover_url: input.coverUrl ?? null,
    cover_media_id: input.coverMediaId ?? null,
    cover_alt: input.coverAlt ?? null,
    content_html: input.contentHtml,
    content_json: input.contentJson ?? null,
    category: input.category ?? null,
    tags: input.tags,
    seo_title: input.seoTitle ?? null,
    seo_description: input.seoDescription ?? null,
    og_title: input.ogTitle ?? null,
    og_description: input.ogDescription ?? null,
    og_image_url: input.ogImageUrl ?? null,
    status: input.status,
  };
}
