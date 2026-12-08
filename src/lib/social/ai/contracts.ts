import { z } from "zod";
import { PLATFORMS, TARGET_KINDS } from "../types";

/** An AI reply that could not be read as a contract value. */
export class AiReplyError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "AiReplyError";
    this.status = status;
  }
}

const platform = z.enum(PLATFORMS);
const promptText = (max: number) => z.string().min(1).max(max);

export const aiActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("hooks"), text: promptText(4_000), platform }),
  z.object({ action: z.literal("caption"), text: promptText(4_000), platform }),
  z.object({ action: z.literal("variants"), text: promptText(4_000), platforms: z.array(platform).min(1).max(7) }),
  z.object({ action: z.literal("thread"), text: promptText(8_000) }),
  z.object({ action: z.literal("carousel"), text: promptText(8_000), platform }),
  z.object({ action: z.literal("hashtags"), text: promptText(4_000), platform }),
  z.object({ action: z.literal("seo"), title: promptText(300), body: promptText(20_000) }),
  z.object({
    action: z.literal("repurpose"),
    articleId: z.uuid(),
    title: z.string().max(300),
    text: z.string().max(20_000),
    platforms: z.array(platform).min(1),
  }),
  z.object({ action: z.literal("expand"), postId: z.uuid(), text: z.string().max(20_000) }),
]);

export type AiAction = z.infer<typeof aiActionSchema>;

const hookOutput = z.object({ hooks: z.array(z.string().min(1).max(400)).min(3).max(10) });
const captionOutput = z.object({ caption: z.string().min(1).max(5_000) });
const variantsOutput = z.object({ variants: z.partialRecord(z.enum(PLATFORMS), z.string().min(1)) });
const threadOutput = z.object({ parts: z.array(z.string().min(1)).min(1).max(25) });
const carouselOutput = z.object({
  slides: z.array(z.object({ title: z.string().max(120), body: z.string().max(600) })).min(2).max(10),
});
const hashtagsOutput = z.object({
  hashtags: z.array(z.string().regex(/^#[\p{L}\p{N}_]+$/u)).min(3).max(15),
});
const seoOutput = z.object({
  seoTitle: z.string().max(120),
  seoDescription: z.string().max(300),
  slug: z.string().max(90),
});
const repurposeOutput = z.object({
  drafts: z.array(z.object({
    platform: z.enum(PLATFORMS),
    kind: z.enum(TARGET_KINDS),
    content: z.string().min(1),
  })).min(1).max(14),
});
const expandOutput = z.object({
  title: z.string().trim().min(3).max(160),
  excerpt: z.string().max(300),
  contentHtml: z.string().trim().min(1).max(50_000),
});

/** Validated output contract for each action, keyed by its action name. */
export const aiOutputSchemas = {
  hooks: hookOutput,
  caption: captionOutput,
  variants: variantsOutput,
  thread: threadOutput,
  carousel: carouselOutput,
  hashtags: hashtagsOutput,
  seo: seoOutput,
  repurpose: repurposeOutput,
  expand: expandOutput,
} satisfies Record<AiAction["action"], z.ZodType>;

export type AiOutput<A extends keyof typeof aiOutputSchemas = keyof typeof aiOutputSchemas> = z.infer<
  (typeof aiOutputSchemas)[A]
>;

const FENCED = /^```(?:json)?\s*([\s\S]*?)\s*```$/u;

/** Reads a model reply as JSON, tolerating a Markdown code fence, and validates it. */
export function parseAiJson<T>(raw: string, schema: z.ZodType<T>): T {
  const trimmed = raw.trim();
  const body = FENCED.exec(trimmed)?.[1] ?? trimmed;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new AiReplyError("The AI reply was not valid JSON.", 502);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AiReplyError("The AI reply did not match the expected shape.", 502);
  return parsed.data;
}

/** Cuts text to a limit at a word boundary, hard-slicing when there is none. */
export function clampToLimit(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const boundary = cut.search(/\s\S*$/u);
  return boundary === -1 ? cut : cut.slice(0, boundary).trim();
}
