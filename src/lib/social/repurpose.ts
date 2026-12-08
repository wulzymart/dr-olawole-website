import "server-only";
import { getArticle } from "@/lib/articles/service";
import { getDb } from "@/lib/db";
import { toPlainText } from "@/lib/sanitize";
import { AiReplyError, clampToLimit, type AiAction } from "./ai/contracts";
import { generateSocialAi } from "./ai/generate";
import type { PostInput } from "./inputs";
import { createPost, StudioError, type CreatePostOptions, type DbHandle, type PostSource } from "./posts";
import type { Platform, TargetKind } from "./types";

/** Longest article body the AI contract accepts. */
export const REPURPOSE_TEXT_LIMIT = 20_000;

/** The article fields repurposing reads. */
export interface RepurposeArticle {
  id: string;
  title: string;
  content_html: string;
  status: "draft" | "published";
}

/** One draft the AI proposed, before it becomes a post. */
export interface RepurposeDraft {
  platform: Platform;
  kind: TargetKind;
  content: string;
}

/** The repurpose action, carrying the article content the prompt needs. */
export type RepurposeAction = Extract<AiAction, { action: "repurpose" }>;

/** The side effects of repurposing, injectable so tests avoid the database and the AI. */
export interface RepurposeDeps {
  loadArticle?: (id: string) => Promise<RepurposeArticle | null>;
  generate?: (action: RepurposeAction) => Promise<RepurposeDraft[]>;
  createPost?: (input: PostInput, source: PostSource, options: CreatePostOptions, db: DbHandle) => Promise<{ id: string }>;
}

async function generateDrafts(action: RepurposeAction): Promise<RepurposeDraft[]> {
  const output = await generateSocialAi(action);
  if (!("drafts" in output)) throw new AiReplyError("The AI reply did not match the expected shape.", 502);
  return output.drafts;
}

/**
 * Turns a published article into one draft post per AI draft, each linked to
 * the article and left unscheduled so it can be scheduled on its own. All
 * posts are written in one transaction: a failure keeps none of them.
 */
export async function articleToSocialDrafts(
  articleId: string,
  deps: RepurposeDeps = {},
): Promise<{ postIds: string[] }> {
  const loadArticle = deps.loadArticle ?? getArticle;
  const generate = deps.generate ?? generateDrafts;
  const savePost = deps.createPost ?? createPost;

  const article = await loadArticle(articleId);
  if (!article) throw new StudioError(404, "That article could not be found.");
  if (article.status !== "published") throw new StudioError(409, "Only a published article can become social posts.");

  const drafts = await generate({
    action: "repurpose",
    articleId: article.id,
    title: clampToLimit(article.title, 300),
    text: clampToLimit(toPlainText(article.content_html), REPURPOSE_TEXT_LIMIT),
  });

  const postIds = await getDb().transaction(async (tx) => {
    const ids: string[] = [];
    for (const draft of drafts) {
      const { id } = await savePost({
        title: article.title,
        body: draft.content,
        linkUrl: null,
        scheduledAt: null,
        tags: [],
        targets: [{
          platform: draft.platform,
          kind: draft.kind,
          content: draft.content,
          mediaIds: [],
          options: {},
        }],
      }, "article", { articleId: article.id }, tx);
      ids.push(id);
    }
    return ids;
  });
  return { postIds };
}
