import "server-only";
import { asc, desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { assistantConversations, assistantMessages } from "@/lib/db/schema";
import { createHermesSession } from "./hermes";

const DEFAULT_TITLE = "New conversation";
const TITLE_LIMIT = 60;

export type MessageRole = "user" | "assistant" | "system" | "tool";

/** The Hermes memory key that ties a conversation to its gateway session. */
export function memoryKey(conversationId: string): string {
  return `studio:assistant:${conversationId}`;
}

/** A one-line conversation title: the first 60 characters of the text. */
export function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line ? line.slice(0, TITLE_LIMIT) : DEFAULT_TITLE;
}

/** The row createConversation persists: the local id and its Hermes session mapping. */
export type ConversationInsert = {
  id: string;
  title: string;
  hermes_session_id: string;
  hermes_session_key: string;
};

export type CreateConversationDeps = {
  newId?: () => string;
  createSession?: (title: string) => Promise<{ id: string }>;
  insert?: (row: ConversationInsert) => Promise<{ id: string }>;
};

async function insertConversation(row: ConversationInsert): Promise<{ id: string }> {
  const [saved] = await getDb().insert(assistantConversations).values(row)
    .returning({ id: assistantConversations.id });
  return saved;
}

/**
 * Creates the Hermes session first, then stores the conversation that points at it.
 * The id is generated up front so the memory key is known before the row exists.
 */
export async function createConversation(
  deps: CreateConversationDeps = {},
): Promise<{ id: string; hermesSessionId: string }> {
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const createSession = deps.createSession ?? createHermesSession;
  const insert = deps.insert ?? insertConversation;

  const id = newId();
  const session = await createSession(DEFAULT_TITLE);
  await insert({
    id,
    title: DEFAULT_TITLE,
    hermes_session_id: session.id,
    hermes_session_key: memoryKey(id),
  });
  return { id, hermesSessionId: session.id };
}

export type AppendMessageInput = {
  conversationId: string;
  role: MessageRole;
  content: string;
  parts?: unknown;
  runId?: string;
};

/** Persists a message and bumps the conversation so it sorts to the top of the list. */
export async function appendMessage(input: AppendMessageInput): Promise<{ id: string }> {
  const db = getDb();
  const [message] = await db.insert(assistantMessages).values({
    conversation_id: input.conversationId,
    role: input.role,
    content: input.content,
    parts: input.parts ?? [],
    hermes_run_id: input.runId ?? null,
  }).returning({ id: assistantMessages.id });
  await db.update(assistantConversations)
    .set({ updated_at: new Date().toISOString() })
    .where(eq(assistantConversations.id, input.conversationId));
  return message;
}

/** Conversations for the sidebar, most recently active first. */
export async function listConversations() {
  return getDb().select({
    id: assistantConversations.id,
    title: assistantConversations.title,
    archived: assistantConversations.archived,
    updatedAt: assistantConversations.updated_at,
  }).from(assistantConversations).orderBy(desc(assistantConversations.updated_at));
}

/** One conversation with its Hermes session, or null when it does not exist. */
export async function getConversation(id: string) {
  const [conversation] = await getDb().select().from(assistantConversations)
    .where(eq(assistantConversations.id, id)).limit(1);
  return conversation ?? null;
}

/** A conversation's messages in the order they were created. */
export async function conversationMessages(conversationId: string) {
  return getDb().select({
    id: assistantMessages.id,
    role: assistantMessages.role,
    content: assistantMessages.content,
    parts: assistantMessages.parts,
    runId: assistantMessages.hermes_run_id,
    createdAt: assistantMessages.created_at,
  }).from(assistantMessages)
    .where(eq(assistantMessages.conversation_id, conversationId))
    .orderBy(asc(assistantMessages.created_at));
}
