import "server-only";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { socialIdeas } from "@/lib/db/schema";
import { PLATFORMS } from "./types";

/** The lifecycle of an idea: captured, turned into content, or filed away. */
export const IDEA_STATUSES = ["inbox", "used", "archived"] as const;

export type IdeaStatus = (typeof IDEA_STATUSES)[number];

/** One idea row as stored. */
export type Idea = typeof socialIdeas.$inferSelect;

export const ideaInput = z.object({
  title: z.string().trim().min(1).max(200),
  notes: z.string().max(2000).default(""),
  platforms: z.array(z.enum(PLATFORMS)).max(7).default([]),
  tags: z.array(z.string().trim().max(40)).max(10).default([]),
});

export type IdeaInput = z.infer<typeof ideaInput>;

/** The public JSON for an idea, shared by the REST API and MCP so they cannot drift. */
export function ideaJson(idea: Idea) {
  return {
    id: idea.id,
    title: idea.title,
    notes: idea.notes,
    platforms: idea.platforms,
    status: idea.status,
    tags: idea.tags,
    usedAt: idea.used_at,
    createdAt: idea.created_at,
    updatedAt: idea.updated_at,
  };
}

export async function createIdea(input: IdeaInput): Promise<{ id: string }> {
  const data = ideaInput.parse(input);
  const [idea] = await getDb().insert(socialIdeas).values({
    title: data.title,
    notes: data.notes,
    platforms: data.platforms,
    tags: data.tags,
  }).returning({ id: socialIdeas.id });
  return { id: idea.id };
}

/** Lists ideas newest first, optionally only those in one status. */
export async function listIdeas(status?: IdeaStatus): Promise<Idea[]> {
  return getDb().select().from(socialIdeas)
    .where(status ? eq(socialIdeas.status, status) : undefined)
    .orderBy(desc(socialIdeas.created_at));
}

export async function getIdea(id: string): Promise<Idea | null> {
  const [idea] = await getDb().select().from(socialIdeas).where(eq(socialIdeas.id, id));
  return idea ?? null;
}

/** Marks an idea as turned into content and returns the updated row. */
export async function markIdeaUsed(id: string): Promise<Idea | null> {
  const [idea] = await getDb().update(socialIdeas)
    .set({ status: "used", used_at: new Date().toISOString() })
    .where(eq(socialIdeas.id, id))
    .returning();
  return idea ?? null;
}

export async function archiveIdea(id: string): Promise<void> {
  await getDb().update(socialIdeas).set({ status: "archived" }).where(eq(socialIdeas.id, id));
}

/**
 * The idea as plain composer text: the trimmed title, then the notes after a
 * blank line. No HTML processing - the composer treats it as plain text.
 */
export function ideaToComposerText(idea: { title: string; notes: string }): string {
  return [idea.title.trim(), idea.notes.trim()].filter(Boolean).join("\n\n");
}
