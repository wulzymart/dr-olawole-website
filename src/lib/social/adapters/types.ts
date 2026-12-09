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

export interface MetricSnapshot {
  impressions?: number;
  reach?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  clicks?: number;
  followers?: number;
}

export type InboxKind = "comment" | "dm" | "mention" | "review";

export interface InboxRecord {
  externalId: string;
  kind: InboxKind;
  authorName: string;
  authorAvatar?: string | null;
  body: string;
  permalink?: string | null;
  parentExternalId?: string | null;
  receivedAt: string;
}

/** One post the account published outside the studio, as its platform reports it. */
export interface HistoryRecord {
  externalId: string;
  body: string;
  permalink: string | null;
  publishedAt: string;
  metrics: MetricSnapshot;
}

export interface EngagementAdapter {
  /** Reads the metrics of one published result; `kind` picks the platform mapping. */
  analytics(result: PublishResult, kind: TargetKind): Promise<MetricSnapshot>;
  /** Reads account-level metrics (the follower trend). Absent when the platform has no account tool. */
  accountAnalytics?(result: PublishResult): Promise<MetricSnapshot>;
  inboxKinds(): InboxKind[];
  listInbox(input: {
    since: string;
    /** The platform-side account the read runs for; mappings build their tool payload from it. */
    account: { externalId: string | null };
    posts: { providerPostId: string; kind: TargetKind }[];
  }): Promise<InboxRecord[]>;
  /** Reads the account's own published history. Absent when the platform has no history tool. */
  listHistory?(input: { account: { externalId: string | null } }): Promise<HistoryRecord[]>;
  reply?(item: InboxRecord, body: string): Promise<void>;
}
