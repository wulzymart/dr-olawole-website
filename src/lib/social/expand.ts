import "server-only";
import { saveArticle, type ArticleEditorInput } from "@/lib/articles/service";
import { sanitizeRich } from "@/lib/sanitize";
import { AiReplyError, clampToLimit, type AiAction } from "./ai/contracts";
import { generateSocialAi } from "./ai/generate";
import { getPost, StudioError } from "./posts";

/** Longest post text the AI contract accepts. */
export const EXPAND_TEXT_LIMIT = 20_000;

/** The post fields expanding reads: the master body and every target text. */
export interface ExpandPost {
  id: string;
  body: string;
  targets: { content: string }[];
}

/** One AI expansion, before it becomes an article. */
export interface ExpandDraft {
  title: string;
  excerpt: string;
  contentHtml: string;
}

/** The expand action, carrying the post text the prompt needs. */
export type ExpandAction = Extract<AiAction, { action: "expand" }>;

/** The side effects of expanding, injectable so tests avoid the database and the AI. */
export interface ExpandDeps {
  loadPost?: (id: string) => Promise<ExpandPost | null>;
  generate?: (action: ExpandAction) => Promise<ExpandDraft>;
  saveArticle?: (input: ArticleEditorInput) => Promise<{ id: string; slug: string }>;
}

async function generateExpansion(action: ExpandAction): Promise<ExpandDraft> {
  const output = await generateSocialAi(action);
  if (!("contentHtml" in output)) throw new AiReplyError("The AI reply did not match the expected shape.", 502);
  return output;
}

/** Joins the master body with every target text, dropping blanks and repeats. */
function postText(post: ExpandPost): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const raw of [post.body, ...post.targets.map((target) => target.content)]) {
    const text = raw.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    parts.push(text);
  }
  return parts.join("\n\n");
}

/**
 * Turns a saved social post into a draft article: the post's text goes to the
 * AI, the returned HTML is sanitized, and the article is saved as a draft so a
 * person reviews it before publishing. Returns the new article id.
 */
export async function socialPostToArticleDraft(
  postId: string,
  deps: ExpandDeps = {},
): Promise<{ articleId: string }> {
  const loadPost = deps.loadPost ?? getPost;
  const generate = deps.generate ?? generateExpansion;
  const save = deps.saveArticle ?? saveArticle;

  const post = await loadPost(postId);
  if (!post) throw new StudioError(404, "That post could not be found.");

  const text = clampToLimit(postText(post), EXPAND_TEXT_LIMIT);
  if (!text) throw new StudioError(409, "This post has no text to expand.");

  const expansion = await generate({ action: "expand", postId: post.id, text });

  const saved = await save({
    title: expansion.title,
    excerpt: expansion.excerpt,
    cover_alt: null,
    content_html: sanitizeRich(expansion.contentHtml),
    content_json: null,
    category: null,
    tags: [],
    seo_title: null,
    seo_description: null,
    status: "draft",
  });
  return { articleId: saved.id };
}
