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
