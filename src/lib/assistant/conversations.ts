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
  idempotencyKey?: string;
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
    idempotency_key: input.idempotencyKey ?? null,
  }).returning({ id: assistantMessages.id });

  const patch: { updated_at: string; title?: string } = { updated_at: new Date().toISOString() };
  if (input.role === "user") {
    const [conversation] = await db.select({ title: assistantConversations.title })
      .from(assistantConversations)
      .where(eq(assistantConversations.id, input.conversationId))
      .limit(1);
    // The first user message names the conversation; a title already set is kept.
    if (conversation?.title === DEFAULT_TITLE) patch.title = titleFrom(input.content);
  }
  await db.update(assistantConversations)
    .set(patch)
    .where(eq(assistantConversations.id, input.conversationId));
  return message;
}

/** A stored message that already used this idempotency key, or null. */
export async function messageByIdempotencyKey(key: string) {
  const [message] = await getDb().select({
    id: assistantMessages.id,
    conversationId: assistantMessages.conversation_id,
    runId: assistantMessages.hermes_run_id,
    createdAt: assistantMessages.created_at,
  }).from(assistantMessages).where(eq(assistantMessages.idempotency_key, key)).limit(1);
  return message ?? null;
}

/** Records the Hermes run started for a stored user message. */
export async function setMessageRunId(messageId: string, runId: string): Promise<void> {
  await getDb().update(assistantMessages)
    .set({ hermes_run_id: runId })
    .where(eq(assistantMessages.id, messageId));
}

/** Deletes a stored message, releasing its idempotency key after a failed start. */
export async function deleteMessage(messageId: string): Promise<void> {
  await getDb().delete(assistantMessages).where(eq(assistantMessages.id, messageId));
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

/** Hides a conversation from the assistant list without deleting its history. */
export async function archiveConversation(id: string): Promise<void> {
  await getDb().update(assistantConversations)
    .set({ archived: true })
    .where(eq(assistantConversations.id, id));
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
