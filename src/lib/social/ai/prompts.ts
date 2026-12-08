import type { CompleteMessage, CompleteRequest } from "@/lib/ai/complete";
import { PLATFORM_LABELS, textLimit } from "../platforms";
import type { Platform } from "../types";
import type { AiAction } from "./contracts";

const SYSTEM = [
  "You are a medical content assistant for a doctor's practice.",
  "Preserve every fact in the supplied content and keep its level of certainty.",
  "Do not invent medical claims, advice, diagnoses, promises or unsupported information.",
  "Return only JSON that matches the requested contract, without Markdown fences, labels or commentary.",
].join(" ");

const SHAPES: Record<AiAction["action"], string> = {
  hooks: '{"hooks": ["...", "..."]}',
  caption: '{"caption": "..."}',
  variants: '{"variants": {"<platform>": "..."}}',
  thread: '{"parts": ["...", "..."]}',
  carousel: '{"slides": [{"title": "...", "body": "..."}]}',
  hashtags: '{"hashtags": ["#...", "..."]}',
  seo: '{"seoTitle": "...", "seoDescription": "...", "slug": "..."}',
  repurpose: '{"drafts": [{"platform": "...", "kind": "...", "content": "..."}]}',
  expand: '{"title": "...", "excerpt": "...", "contentHtml": "..."}',
};

function platformContext(platform: Platform): string {
  return `${PLATFORM_LABELS[platform]} (text limit ${textLimit(platform)} characters)`;
}

function instruction(action: AiAction): string {
  switch (action.action) {
    case "hooks":
      return `Write 3 to 10 short hook options for ${platformContext(action.platform)}, each within its text limit.`;
    case "caption":
      return `Write one caption for ${platformContext(action.platform)}.`;
    case "variants":
      return `Write one post variant for each requested platform, within each platform's text limit: ${action.platforms
        .map(platformContext)
        .join(", ")}. Return variants only for those platforms.`;
    case "thread":
      return "Write a thread of 1 to 25 parts, each part a self-contained post.";
    case "carousel":
      return `Write 2 to 10 carousel slides with a short title and body for ${platformContext(action.platform)}.`;
    case "hashtags":
      return `Suggest 3 to 15 relevant hashtags for ${PLATFORM_LABELS[action.platform]}. Each tag starts with # and uses only letters, numbers or underscores.`;
    case "seo":
      return "Write an SEO title (max 120 characters), an SEO description (max 300 characters) and a URL slug (max 90 characters) for this article.";
    case "repurpose":
      return "Turn this article into ready-to-post drafts for several platforms, each with its platform, target kind and content.";
    case "expand":
      return "Expand this post idea into a full post with a title, an excerpt and HTML content.";
  }
}

function content(action: AiAction): string {
  switch (action.action) {
    case "seo":
      return `Title:\n${action.title}\n\nBody:\n${action.body}`;
    case "repurpose":
      return `Title:\n${action.title}\n\nArticle:\n${action.text}`;
    case "expand":
      return `Post ID: ${action.postId}`;
    default:
      return action.text;
  }
}

function userMessage(action: AiAction): string {
  return [
    instruction(action),
    "",
    "Content:",
    content(action),
    "",
    `Return JSON in this shape: ${SHAPES[action.action]}`,
  ].join("\n");
}

/** Builds the provider request for an AI action: one system message and one user message. */
export function promptFor(action: AiAction): CompleteRequest {
  const messages: CompleteMessage[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: userMessage(action) },
  ];
  return { messages };
}
