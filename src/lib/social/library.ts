import "server-only";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { socialHashtagSets, socialTemplates } from "@/lib/db/schema";
import { normalizeHashtags } from "./hashtags";
import { PLATFORMS, TARGET_KINDS } from "./types";

// The normalizer is client-safe and lives in its own module so the composer can
// reuse it; server callers keep importing it from here.
export { normalizeHashtags };

/** One template row as stored. */
export type Template = typeof socialTemplates.$inferSelect;

/** One hashtag set row as stored. */
export type HashtagSet = typeof socialHashtagSets.$inferSelect;

export const templateInput = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(TARGET_KINDS).default("post"),
  body: z.string().max(5000).default(""),
  platforms: z.array(z.enum(PLATFORMS)).max(7).default([]),
});

export type TemplateInput = z.infer<typeof templateInput>;

export const hashtagSetInput = z.object({
  name: z.string().trim().min(1).max(120),
  tags: z.array(z.string()).min(1).max(60).transform(normalizeHashtags),
});

export type HashtagSetInput = z.infer<typeof hashtagSetInput>;

export async function listTemplates(): Promise<Template[]> {
  return getDb().select().from(socialTemplates).orderBy(desc(socialTemplates.updated_at));
}

export async function createTemplate(input: TemplateInput): Promise<{ id: string }> {
  const data = templateInput.parse(input);
  const [template] = await getDb().insert(socialTemplates).values({
    name: data.name,
    kind: data.kind,
    body: data.body,
    platforms: data.platforms,
  }).returning({ id: socialTemplates.id });
  return { id: template.id };
}

export async function deleteTemplate(id: string): Promise<void> {
  await getDb().delete(socialTemplates).where(eq(socialTemplates.id, id));
}

export async function listHashtagSets(): Promise<HashtagSet[]> {
  return getDb().select().from(socialHashtagSets).orderBy(desc(socialHashtagSets.updated_at));
}

export async function createHashtagSet(input: HashtagSetInput): Promise<{ id: string }> {
  const data = hashtagSetInput.parse(input);
  const [hashtagSet] = await getDb().insert(socialHashtagSets).values({
    name: data.name,
    tags: data.tags,
  }).returning({ id: socialHashtagSets.id });
  return { id: hashtagSet.id };
}

export async function deleteHashtagSet(id: string): Promise<void> {
  await getDb().delete(socialHashtagSets).where(eq(socialHashtagSets.id, id));
}
