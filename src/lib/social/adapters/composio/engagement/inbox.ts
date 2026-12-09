import type { Platform } from "../../../types";
import type { InboxKind, InboxRecord } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";

/** The fields every inbox mapping shares. */
interface InboxMappingBase {
  listTool: string;
  /** Null when the toolkit has no reply action. */
  replyTool: string | null;
  /** The inbox kinds the list tool returns. */
  kinds: InboxKind[];
  /** Normalizes the list output into the records the studio stores. */
  items: (value: unknown, platform: Platform) => InboxRecord[];
  /** Builds the reply payload from the item being answered. */
  replyInput: (item: InboxRecord, body: string) => Record<string, unknown>;
}

/**
 * A tool that reads the whole account (mentions): it runs once per account and
 * takes no post.
 */
export interface AccountInboxMapping extends InboxMappingBase {
  scope: "account";
  listInput: (
    account: { externalId: string | null },
    since: string,
  ) => Record<string, unknown>;
}

/**
 * A tool that reads one published post (comments): it runs once per post.
 */
export interface PostInboxMapping extends InboxMappingBase {
  scope: "post";
  /**
   * Builds the list payload from the connected account, one published post and
   * the sync window. The inbox sync passes at most the last 10 posts published
   * in the last 14 days per account to stay inside the Composio quota.
   */
  listInput: (
    account: { externalId: string | null },
    post: { providerPostId: string },
    since: string,
  ) => Record<string, unknown>;
}

/** The inbox read and reply wiring for one platform. */
export type InboxMapping = AccountInboxMapping | PostInboxMapping;

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as UnknownRecord) : null;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Reads the entries of a payload: a bare array, or the `data` array Graph-style tools return. */
function entries(value: unknown): UnknownRecord[] {
  const list = Array.isArray(value) ? value : asRecord(value)?.data;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    const record = asRecord(entry);
    return record ? [record] : [];
  });
}

/** The id a tool needs for the connected account. */
function accountId(account: { externalId: string | null }): string {
  if (!account.externalId) throw new Error("The connected account is missing its platform id.");
  return account.externalId;
}

interface ItemFields {
  externalId: unknown;
  kind: InboxKind;
  authorName?: unknown;
  authorAvatar?: unknown;
  body?: unknown;
  permalink?: unknown;
  parentExternalId?: unknown;
  receivedAt: unknown;
}

/** Builds the canonical record, skipping entries without an id or timestamp. */
function toRecord(fields: ItemFields): InboxRecord | null {
  const externalId = asText(fields.externalId);
  const receivedAt = asText(fields.receivedAt);
  if (!externalId || !receivedAt) return null;
  const avatar = asText(fields.authorAvatar);
  return {
    externalId,
    kind: fields.kind,
    authorName: asText(fields.authorName),
    ...(avatar ? { authorAvatar: avatar } : {}),
    body: asText(fields.body),
    permalink: asText(fields.permalink) || null,
    parentExternalId: asText(fields.parentExternalId) || null,
    receivedAt,
  };
}

/** Meta comment entries: Instagram uses text/timestamp, Facebook message/created_time. */
function commentItems(value: unknown): InboxRecord[] {
  return entries(value).flatMap((entry) => {
    const from = asRecord(entry.from);
    const parent = asRecord(entry.parent);
    const item = toRecord({
      externalId: entry.id,
      kind: "comment",
      authorName: entry.username ?? from?.username ?? from?.name,
      authorAvatar: entry.profile_pic_url ?? from?.profile_pic_url,
      body: entry.text ?? entry.message,
      permalink: entry.permalink_url,
      parentExternalId: entry.parent_id ?? parent?.id,
      receivedAt: entry.timestamp ?? entry.created_time,
    });
    return item ? [item] : [];
  });
}

/** X mentions come as posts plus an `includes.users` expansion holding the author. */
function xItems(value: unknown): InboxRecord[] {
  const users = new Map<string, UnknownRecord>();
  const expanded = asRecord(asRecord(value)?.includes)?.users;
  if (Array.isArray(expanded)) {
    for (const user of expanded) {
      const record = asRecord(user);
      const id = asText(record?.id);
      if (record && id) users.set(id, record);
    }
  }
  return entries(value).flatMap((entry) => {
    const author = users.get(asText(entry.author_id));
    const username = asText(author?.username);
    const id = asText(entry.id);
    const repliedTo = Array.isArray(entry.referenced_tweets)
      ? entry.referenced_tweets.map((ref) => asRecord(ref)).find((ref) => ref?.type === "replied_to")
      : undefined;
    const item = toRecord({
      externalId: entry.id,
      kind: "mention",
      authorName: author?.name ?? author?.username,
      authorAvatar: author?.profile_image_url,
      body: entry.text,
      permalink: id && username ? `https://x.com/${username}/status/${id}` : undefined,
      parentExternalId: repliedTo?.id,
      receivedAt: entry.created_at,
    });
    return item ? [item] : [];
  });
}

/** Threads mentions carry the author and permalink on the post itself. */
function threadsItems(value: unknown): InboxRecord[] {
  return entries(value).flatMap((entry) => {
    const owner = asRecord(entry.owner);
    const item = toRecord({
      externalId: entry.id,
      kind: "mention",
      authorName: entry.username ?? owner?.username,
      authorAvatar: entry.profile_pic ?? owner?.profile_pic,
      body: entry.text,
      permalink: entry.permalink,
      parentExternalId: entry.replied_to_id ?? asRecord(entry.replied_to)?.id,
      receivedAt: entry.timestamp,
    });
    return item ? [item] : [];
  });
}

/** Inbox mappings per platform. A platform is absent when its toolkit cannot read an inbox. */
export const INBOX_MAPPINGS: Partial<Record<Platform, InboxMapping>> = {
  instagram: {
    scope: "post",
    listTool: COMPOSIO_TOOLS.instagram.listComments,
    replyTool: COMPOSIO_TOOLS.instagram.replyComment,
    kinds: ["comment"],
    // The comments edge pages by cursor, not by time; the sync bounds the
    // window through the posts it passes.
    listInput: (_account, post) => ({
      ig_media_id: post.providerPostId,
      fields: "id,text,username,timestamp,parent_id,from",
    }),
    items: commentItems,
    replyInput: (item, body) => ({ ig_comment_id: item.externalId, message: body }),
  },
  facebook: {
    scope: "post",
    listTool: COMPOSIO_TOOLS.facebook.listComments,
    replyTool: COMPOSIO_TOOLS.facebook.replyComment,
    kinds: ["comment"],
    listInput: (account, post) => ({
      object_id: post.providerPostId,
      ...(account.externalId ? { page_id: account.externalId } : {}),
      fields: "id,message,created_time,from,parent,permalink_url",
      filter: "stream",
      limit: 100,
    }),
    items: commentItems,
    replyInput: (item, body) => ({ object_id: item.externalId, message: body }),
  },
  x: {
    scope: "account",
    listTool: COMPOSIO_TOOLS.x.listMentions,
    replyTool: COMPOSIO_TOOLS.x.createPost,
    kinds: ["mention"],
    listInput: (account, since) => ({
      id: accountId(account),
      start_time: since,
      max_results: 100,
      tweet_fields: ["created_at", "author_id", "referenced_tweets"],
      expansions: ["author_id"],
      user_fields: ["name", "username", "profile_image_url"],
    }),
    items: xItems,
    replyInput: (item, body) => ({ text: body, reply_in_reply_to_tweet_id: item.externalId }),
  },
  threads: {
    scope: "account",
    listTool: COMPOSIO_TOOLS.threads.listMentions,
    replyTool: COMPOSIO_TOOLS.threads.replyMention,
    kinds: ["mention"],
    listInput: (account, since) => ({
      user_id: account.externalId ?? "me",
      since,
      limit: 100,
    }),
    items: threadsItems,
    replyInput: (item, body) => ({
      reply_to_id: item.externalId,
      reply_source: "mention",
      media_type: "TEXT",
      text: body,
    }),
  },
};
