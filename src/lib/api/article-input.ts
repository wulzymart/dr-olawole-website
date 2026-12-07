import { z } from "zod";
import type { ArticleEditorInput } from "@/lib/articles/service";

/**
 * The camelCase article document the REST API accepts. Bounds mirror the
 * dashboard editor (`articleEditorInput`); the title itself only has to be
 * present here because the editor schema is the one that enforces its
 * 3-character minimum when the route maps this input.
 */
export const articleInput = z.object({
  title: z.string().trim().min(1, "Give the article a title").max(160),
  slug: z.string().trim().max(90).optional(),
  excerpt: z.string().trim().max(300).default(""),
  contentHtml: z.string().max(400_000).default(""),
  contentJson: z.unknown().optional(),
  coverMediaId: z.uuid().optional(),
  coverAlt: z.string().trim().max(200).nullish(),
  category: z.string().trim().max(60).nullish(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  seoTitle: z.string().trim().max(120).nullish(),
  seoDescription: z.string().trim().max(300).nullish(),
  ogTitle: z.string().trim().max(120).nullish(),
  ogDescription: z.string().trim().max(300).nullish(),
  ogImageUrl: z.string().trim().max(600).nullish(),
  status: z.enum(["draft", "published"]).default("draft"),
});

export type ArticleInput = z.infer<typeof articleInput>;

/**
 * Maps the API document onto the editor's snake_case shape. `id` stays absent:
 * the route that updates an article adds it from the path. There is no cover
 * URL field in the API; covers are chosen from the media library by id.
 */
export function toEditorInput(input: ArticleInput): ArticleEditorInput {
  return {
    title: input.title,
    slug: input.slug,
    excerpt: input.excerpt,
    cover_url: null,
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
