import { z } from "zod";
import type { InboxKind, InboxRecord } from "./adapters/types";
import { PLATFORMS, type Platform } from "./types";

/** Every kind of inbox item the studio stores. */
export const INBOX_KINDS = ["comment", "dm", "mention", "review"] as const;

/** How many inbox items one page shows. */
export const INBOX_PAGE_SIZE = 25;

/** The item fields a reply decision reads. */
export interface ReplyTarget {
  kind: InboxKind;
  platform: Platform;
}

/** The adapter surface a reply decision reads. */
export interface ReplyAdapter {
  inboxKinds(): InboxKind[];
  reply?: unknown;
}

/**
 * Whether the inbox can answer this item in the studio: the platform adapter
 * must read this kind and expose a callable reply. A read-only toolkit still
 * lists its items; it just cannot answer them.
 */
export function canReply(adapter: ReplyAdapter | null, item: ReplyTarget): boolean {
  if (!adapter) return false;
  if (!adapter.inboxKinds().includes(item.kind)) return false;
  return typeof adapter.reply === "function";
}

/** `true` for the truthy spellings a link can carry (`?unread=1`). */
const searchFlag = z
  .union([z.boolean(), z.string()])
  .transform((value) => value === true || value === "1" || value === "true");

/** The inbox filters a link can set. A cursor only continues within one filter set. */
export const inboxFilter = z.object({
  kind: z.enum(INBOX_KINDS).optional(),
  unread: searchFlag.optional(),
  platform: z.enum(PLATFORMS).optional(),
  cursor: z.string().trim().min(1).optional(),
});

export type InboxFilter = z.infer<typeof inboxFilter>;

/** Where the next page starts: the last row's received_at and id. */
export interface InboxCursor {
  receivedAt: string | null;
  id: string;
}

/** Encodes the last row of a page so the next page can continue after it. */
export function encodeInboxCursor(row: { received_at: string | null; id: string }): string {
  return Buffer.from(JSON.stringify([row.received_at, row.id])).toString("base64url");
}

/** Decodes a cursor; anything malformed returns null so a bad link just starts over. */
export function decodeInboxCursor(value: string | undefined): InboxCursor | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [receivedAt, id] = parsed;
    if (receivedAt !== null && (typeof receivedAt !== "string" || Number.isNaN(Date.parse(receivedAt)))) return null;
    if (typeof id !== "string" || !z.uuid().safeParse(id).success) return null;
    return { receivedAt, id };
  } catch {
    return null;
  }
}

/** The adapter provider for a stored account: direct when set, otherwise Composio. */
export function providerOf(provider: string | null): "composio" | "direct" {
  return provider === "direct" ? "direct" : "composio";
}

/** The adapter-facing record for a stored inbox row. */
export function inboxRecordOf(row: {
  external_id: string;
  kind: InboxKind;
  author_name: string;
  author_avatar: string | null;
  body: string;
  permalink: string | null;
  parent_external_id: string | null;
  received_at: string | null;
}): InboxRecord {
  return {
    externalId: row.external_id,
    kind: row.kind,
    authorName: row.author_name,
    ...(row.author_avatar ? { authorAvatar: row.author_avatar } : {}),
    body: row.body,
    permalink: row.permalink,
    parentExternalId: row.parent_external_id,
    receivedAt: row.received_at ?? "",
  };
}
