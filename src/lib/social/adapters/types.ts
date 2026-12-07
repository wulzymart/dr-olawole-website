import type { Platform, TargetKind } from "../types";

export interface PublishMedia {
  id: string;
  url: string;
  /** MIME type of the media, for example "video/mp4". */
  type: string;
  alt: string;
}

export interface PublishInput {
  targetId: string;
  platform: Platform;
  kind: TargetKind;
  text: string;
  title?: string;
  options: Record<string, unknown>;
  media: PublishMedia[];
  account: {
    provider: "composio" | "direct";
    connectedAccountId: string;
    externalId: string | null;
  };
}

export interface PublishResult {
  providerPostId: string;
  url?: string;
  publishedAt: string;
}

export interface PublishAdapter {
  readonly provider: "composio" | "direct";
  supports(platform: Platform, kind: TargetKind): boolean;
  publish(input: PublishInput): Promise<PublishResult>;
}
