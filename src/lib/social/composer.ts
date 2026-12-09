import { normalizeHashtags } from "./hashtags";
import type { TargetInput } from "./inputs";
import type { Platform, TargetKind } from "./types";

export interface ComposerChannel {
  platform: Platform;
  /** The connected account this channel publishes through. */
  accountId: string;
  content: string;
  kind?: TargetKind;
  mediaIds?: string[];
}

/**
 * Turns the composer's channels into post targets. A channel is kept when it
 * has its own text, the master text, or media. The stored content stays the
 * channel's own text: an empty override means "use the master caption", which
 * the publishing worker resolves at publish time.
 */
export function buildTargets(channels: ComposerChannel[], master: string, mediaIds: string[]): TargetInput[] {
  const hasMaster = master.trim().length > 0;
  return channels.flatMap((channel) => {
    const channelMedia = channel.mediaIds ?? mediaIds;
    if (!hasMaster && !channel.content.trim() && channelMedia.length === 0) return [];
    // The action parses this payload with postInput, which fills the
    // defaulted fields (options, mediaIds).
    return [{
      platform: channel.platform,
      accountId: channel.accountId,
      kind: channel.kind ?? "post",
      content: channel.content,
      mediaIds: channelMedia,
    } as TargetInput];
  });
}

/**
 * Inserts a snippet into text without losing what is already there. With a
 * caret inside the text the snippet lands there, padded with a space when it
 * would otherwise join two words. Without one (or at the end) it is appended
 * as a new paragraph. An empty snippet changes nothing.
 */
export function insertAtCaret(text: string, snippet: string, caret?: number | null): string {
  const insertion = snippet.trim();
  if (!insertion) return text;
  if (caret == null || caret >= text.length || caret < 0) {
    if (!text.trim()) return insertion;
    return `${text.trimEnd()}\n\n${insertion}`;
  }
  const before = text.slice(0, caret);
  const after = text.slice(caret);
  const padBefore = before && !/\s$/.test(before) ? " " : "";
  const padAfter = after && !/^\s/.test(after) ? " " : "";
  return `${before}${padBefore}${insertion}${padAfter}${after}`;
}

/** Appends a hashtag set, normalized and de-duplicated, as its own paragraph. */
export function appendHashtags(text: string, tags: string[]): string {
  const normalized = normalizeHashtags(tags);
  if (normalized.length === 0) return text;
  const suffix = normalized.join(" ");
  return text.trim() ? `${text.trimEnd()}\n\n${suffix}` : suffix;
}
