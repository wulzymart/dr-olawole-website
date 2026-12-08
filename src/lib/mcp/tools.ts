import { z } from "zod";
import { audit } from "@/lib/api/audit";
import { articleInput, articlePatchInput, fromArticleRow, mergeArticlePatch, toEditorInput } from "@/lib/api/article-input";
import { consumePublishBudget } from "@/lib/api/rate-limit";
import {
  articleEditorInput,
  articleUrl,
  getArticle,
  listArticles,
  publishArticle,
  saveArticle,
  seoWarnings,
  type ArticleEditorInput,
} from "@/lib/articles/service";
import { getBootstrapAdmin } from "@/lib/auth-bootstrap";
import { fetchImportCandidate } from "@/lib/media/import";
import { completeUpload, initiateUpload, listEditorialMedia, receiveUpload } from "@/lib/media/storage";
import { toPlainText } from "@/lib/sanitize";
import { listAccounts } from "@/lib/social/accounts";
import { createIdea, IDEA_STATUSES, ideaInput, ideaJson, listIdeas } from "@/lib/social/ideas";
import {
  calendarEnd,
  calendarRangeDays,
  calendarStart,
  calendarTimeInput,
  MAX_CALENDAR_RANGE_DAYS,
} from "@/lib/social/calendar-time";
import { postInput, postPatchInput } from "@/lib/social/inputs";
import {
  cancelPost,
  createPost,
  enqueueTargets,
  getPost,
  listPosts,
  publishPost,
  StudioError,
  updatePost,
  type PostWithTargets,
} from "@/lib/social/posts";
import type { McpTool } from "./types";

const DAY_MS = 86_400_000;
/** The calendar tool's default window when the caller sends no range. */
const DEFAULT_RANGE_DAYS = 14;

const idInput = z.object({ id: z.uuid() });

const calendarListInput = z.object({
  from: calendarTimeInput.optional(),
  to: calendarTimeInput.optional(),
});

const postScheduleInput = z.object({
  id: z.uuid(),
  /** Pin a time (null clears it); omit to fill the next free queue slots. */
  scheduledAt: calendarTimeInput.nullable().optional(),
});

const postUpdateInput = postPatchInput.extend({ id: z.uuid() });

const articleUpdateInput = articlePatchInput.extend({ id: z.uuid() });

const mediaListInput = z.object({
  q: z.string().trim().max(200).default(""),
  kind: z.enum(["image", "video"]).optional(),
  page: z.number().int().positive().max(10_000).default(1),
});

const mediaImportInput = z.object({
  url: z.string().trim().min(1).max(2048),
  alt: z.string().trim().max(200).default(""),
});

const ideaListInput = z.object({
  status: z.enum(IDEA_STATUSES).optional(),
});

/** The public JSON for a post, matching the REST document (internal columns stay in). */
function postJson(post: PostWithTargets) {
  return {
    id: post.id,
    title: post.title,
    body: post.body,
    linkUrl: post.link_url,
    status: post.status,
    scheduledAt: post.scheduled_at,
    timezone: post.timezone,
    articleId: post.article_id,
    source: post.source,
    tags: post.tags,
    createdAt: post.created_at,
    updatedAt: post.updated_at,
    targets: post.targets.map((target) => ({
      id: target.id,
      platform: target.platform,
      kind: target.kind,
      accountId: target.account_id,
      content: target.content,
      title: target.title,
      options: target.options,
      status: target.status,
      scheduledAt: target.scheduled_at,
      providerPostId: target.provider_post_id,
      providerUrl: target.provider_url,
      error: target.error,
      attempts: target.attempts,
      publishedAt: target.published_at,
    })),
    media: post.media.map((item) => ({
      id: item.id,
      mediaId: item.media_id,
      position: item.position,
      alt: item.alt,
    })),
  };
}

/** Parses an article document with the editor schema, throwing a readable message. */
function editorInput(input: ArticleEditorInput): ArticleEditorInput {
  const parsed = articleEditorInput.safeParse(input);
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map((issue) => issue.message).join("; ") || "Check the article.");
  }
  return parsed.data;
}

function notFound(what: string): StudioError {
  return new StudioError(404, `${what} not found.`);
}

/** The empty-body rule the publish routes apply: media counts, whitespace does not. */
const MEDIA = /<(?:img|iframe|video|source)\b[^>]*\bsrc="[^"]+"/;

function hasPublishableBody(html: string): boolean {
  return MEDIA.test(html) || Boolean(toPlainText(html).replace(/&nbsp;/gi, "").trim());
}

export const studioTools: McpTool[] = [
  {
    name: "calendar_list",
    description: "List the posts scheduled in a date range (defaults to the next 14 days).",
    scope: "calendar:read",
    input: calendarListInput,
    run: async (args) => {
      const input = calendarListInput.parse(args);
      const from = input.from ? calendarStart(input.from) : new Date().toISOString();
      const to = input.to ? calendarEnd(input.to) : new Date(Date.parse(from) + DEFAULT_RANGE_DAYS * DAY_MS).toISOString();
      const span = calendarRangeDays(from, to);
      if (span < 0) throw new StudioError(400, "from must be on or before to.");
      if (span > MAX_CALENDAR_RANGE_DAYS) {
        throw new StudioError(400, `The range must be ${MAX_CALENDAR_RANGE_DAYS} days or fewer.`);
      }
      const posts = await listPosts({ from, to });
      return {
        from,
        to,
        posts: posts.map((post) => ({
          id: post.id,
          title: post.title,
          status: post.status,
          scheduledAt: post.scheduled_at,
        })),
      };
    },
  },
  {
    name: "post_get",
    description: "Get one post with its targets, media and per-network status.",
    scope: "posts:read",
    input: idInput,
    run: async (args) => {
      const { id } = idInput.parse(args);
      const post = await getPost(id);
      if (!post) throw notFound("Post");
      return postJson(post);
    },
  },
  {
    name: "post_create",
    description: "Create a draft or scheduled post with one target per network.",
    scope: "posts:write",
    input: postInput,
    run: async (args, ctx) => {
      const input = postInput.parse(args);
      const { id } = await createPost(input, "mcp");
      await audit({
        actor: `mcp:${ctx.prefix}`,
        action: "post.create",
        resource: "post",
        resourceId: id,
        detail: { targets: input.targets.length, scheduled: input.scheduledAt !== null },
        ip: ctx.ip,
      });
      return { id };
    },
  },
  {
    name: "post_update",
    description: "Edit a post's content, targets or schedule. Only the fields sent change.",
    scope: "posts:write",
    input: postUpdateInput,
    run: async (args, ctx) => {
      const { id, ...patch } = postUpdateInput.parse(args);
      await updatePost(id, patch);
      await audit({
        actor: `mcp:${ctx.prefix}`,
        action: "post.update",
        resource: "post",
        resourceId: id,
        detail: { fields: Object.keys(patch) },
        ip: ctx.ip,
      });
      return { id };
    },
  },
  {
    name: "post_schedule",
    description: "Set or move a post's scheduled time, or place it in the next free queue slots.",
    scope: "calendar:write",
    input: postScheduleInput,
    run: async (args, ctx) => {
      const { id, scheduledAt: rawScheduledAt } = postScheduleInput.parse(args);
      const scheduledAt = rawScheduledAt === undefined || rawScheduledAt === null
        ? rawScheduledAt
        : calendarStart(rawScheduledAt);
      if (scheduledAt === undefined) {
        const at = await enqueueTargets(id);
        await audit({
          actor: `mcp:${ctx.prefix}`,
          action: "post.schedule",
          resource: "post",
          resourceId: id,
          detail: { mode: "queue", scheduledAt: at },
          ip: ctx.ip,
        });
        return { id, scheduledAt: at };
      }

      await updatePost(id, { scheduledAt });
      await audit({
        actor: `mcp:${ctx.prefix}`,
        action: "post.schedule",
        resource: "post",
        resourceId: id,
        detail: { mode: scheduledAt === null ? "unscheduled" : "scheduled", scheduledAt },
        ip: ctx.ip,
      });
      return { id, scheduledAt };
    },
  },
  {
    name: "post_publish_now",
    description: "Bring a post's pending targets forward so the worker publishes them now.",
    scope: "posts:write",
    input: idInput,
    run: async (args, ctx) => {
      const { id } = idInput.parse(args);
      const budget = consumePublishBudget(ctx.keyId);
      if (!budget.ok) throw new StudioError(429, "Publish limit reached. Try again in a minute.");
      await publishPost(id);
      await audit({
        actor: `mcp:${ctx.prefix}`,
        action: "post.publish",
        resource: "post",
        resourceId: id,
        ip: ctx.ip,
      });
      return { id };
    },
  },
  {
    name: "post_cancel",
    description: "Cancel a post's queued targets. Published and publishing targets stay.",
    scope: "posts:write",
    input: idInput,
    run: async (args, ctx) => {
      const { id } = idInput.parse(args);
      const budget = consumePublishBudget(ctx.keyId);
      if (!budget.ok) throw new StudioError(429, "Publish limit reached. Try again in a minute.");
      const post = await getPost(id);
      if (!post) throw notFound("Post");
      await cancelPost(id);
      await audit({
        actor: `mcp:${ctx.prefix}`,
        action: "post.cancel",
        resource: "post",
        resourceId: id,
        ip: ctx.ip,
      });
      return { id };
    },
  },
  {
    name: "ideas_list",
    description: "List the idea backlog, newest first, optionally filtered by status.",
    scope: "ideas:read",
    input: ideaListInput,
    run: async (args) => {
      const { status } = ideaListInput.parse(args);
      const ideas = await listIdeas(status);
      return { ideas: ideas.map(ideaJson) };
    },
  },
  {
    name: "ideas_create",
    description: "Capture an idea with notes, platforms and tags.",
    scope: "ideas:write",
    input: ideaInput,
    run: async (args, ctx) => {
      const input = ideaInput.parse(args);
      const { id } = await createIdea(input);
      await audit({
        actor: `mcp:${ctx.prefix}`,
        action: "idea.create",
        resource: "idea",
        resourceId: id,
        detail: { platforms: input.platforms.length },
        ip: ctx.ip,
      });
      return { id };
    },
  },
  {
    name: "article_list",
    description: "List every article, newest edit first.",
    scope: "articles:read",
    input: z.object({}),
    run: async () => {
      const articles = await listArticles();
      return {
        articles: articles.map((article) => ({
          id: article.id,
          slug: article.slug,
          title: article.title,
          excerpt: article.excerpt,
          status: article.status,
          category: article.category,
          tags: article.tags,
          publishedAt: article.published_at,
          updatedAt: article.updated_at,
          url: articleUrl(article.slug),
        })),
      };
    },
  },
  {
    name: "article_get",
    description: "Get one article with its full document and SEO fields.",
    scope: "articles:read",
    input: idInput,
    run: async (args) => {
      const { id } = idInput.parse(args);
      const article = await getArticle(id);
      if (!article) throw notFound("Article");
      return {
        id: article.id,
        ...fromArticleRow(article),
        url: articleUrl(article.slug),
        publishedAt: article.published_at,
        updatedAt: article.updated_at,
      };
    },
  },
  {
    name: "article_create",
    description: "Create a draft or published article with full SEO fields and content.",
    scope: "articles:write",
    input: articleInput,
    run: async (args, ctx) => {
      const editor = editorInput(toEditorInput(articleInput.parse(args)));
      const saved = await saveArticle(editor);
      await audit({
        actor: `mcp:${ctx.prefix}`,
        action: "article.create",
        resource: "article",
        resourceId: saved.id,
        detail: { status: editor.status },
        ip: ctx.ip,
      });
      return { id: saved.id, slug: saved.slug, url: articleUrl(saved.slug), warnings: seoWarnings(editor) };
    },
  },
  {
    name: "article_update",
    description: "Apply a partial article document to an existing article.",
    scope: "articles:write",
    input: articleUpdateInput,
    run: async (args, ctx) => {
      const { id, ...patch } = articleUpdateInput.parse(args);
      const article = await getArticle(id);
      if (!article) throw notFound("Article");

      const merged = mergeArticlePatch(fromArticleRow(article), patch);
      const editor = editorInput({ ...toEditorInput(merged), id });
      const saved = await saveArticle(editor);
      await audit({
        actor: `mcp:${ctx.prefix}`,
        action: "article.update",
        resource: "article",
        resourceId: id,
        detail: { status: editor.status },
        ip: ctx.ip,
      });
      return { id: saved.id, slug: saved.slug, url: articleUrl(saved.slug), warnings: seoWarnings(editor) };
    },
  },
  {
    name: "article_publish",
    description: "Publish an article and return its public URL.",
    scope: "articles:write",
    input: idInput,
    run: async (args, ctx) => {
      const { id } = idInput.parse(args);
      const article = await getArticle(id);
      if (!article) throw notFound("Article");
      if (!hasPublishableBody(article.content_html)) throw new Error("Write something before publishing.");

      const published = await publishArticle(id);
      await audit({
        actor: `mcp:${ctx.prefix}`,
        action: "article.publish",
        resource: "article",
        resourceId: published.id,
        detail: { slug: published.slug },
        ip: ctx.ip,
      });
      return published;
    },
  },
  {
    name: "media_list",
    description: "List completed editorial media, newest first, with search, kind and page.",
    scope: "media:read",
    input: mediaListInput,
    run: async (args) => {
      const { q, kind, page } = mediaListInput.parse(args);
      return listEditorialMedia(q, kind, page);
    },
  },
  {
    name: "media_import_url",
    description: "Download a public image or video URL into the media library.",
    scope: "media:write",
    input: mediaImportInput,
    run: async (args, ctx) => {
      const input = mediaImportInput.parse(args);
      const candidate = await fetchImportCandidate(input.url);

      const admin = await getBootstrapAdmin();
      if (!admin) throw new Error("The administrator account is not configured.");

      const id = await initiateUpload(admin.userId, {
        name: candidate.name,
        type: candidate.type,
        size: candidate.file.length,
        alt: input.alt,
      });
      await receiveUpload(id, admin.userId, new Request("http://media.local/upload", {
        method: "PUT",
        headers: { "content-type": candidate.type },
        body: new Uint8Array(candidate.file),
      }));
      const item = await completeUpload(id, admin.userId);
      await audit({
        actor: `mcp:${ctx.prefix}`,
        action: "media.import",
        resource: "media",
        resourceId: id,
        detail: { type: candidate.type, size: candidate.file.length },
        ip: ctx.ip,
      });
      return { id: item.id, url: item.url };
    },
  },
  {
    name: "accounts_list",
    description: "List the connected social accounts and their capabilities.",
    scope: "accounts:read",
    input: z.object({}),
    run: async () => {
      const accounts = await listAccounts();
      return {
        accounts: accounts.map((account) => ({
          id: account.id,
          platform: account.platform,
          provider: account.provider,
          displayName: account.display_name,
          username: account.username,
          avatarUrl: account.avatar_url,
          status: account.status,
          capabilities: account.capabilities,
        })),
      };
    },
  },
];
