import { PLATFORMS, type Platform } from "../../types";
import { registerAdapter, registerEngagementAdapter } from "../registry";
import type { EngagementAdapter, PublishAdapter } from "../types";
import { linkedinAdapter } from "./linkedin";
import { metaAdapters } from "./meta";
import { threadsAdapter, threadsEngagement } from "./threads";
import { tiktokAdapter, tiktokEngagement } from "./tiktok";
import { xAdapter, xEngagement } from "./x";
import { youtubeAdapter, youtubeEngagement } from "./youtube";

/** One platform's direct publish adapter, with engagement only where it can read. */
export interface DirectAdapterPair {
  publish: PublishAdapter;
  engagement?: EngagementAdapter;
}

/**
 * The direct adapters that ship today, keyed by platform. Each per-platform
 * module adds its pair here; a platform without one keeps using the Composio
 * wildcard, so registration stays additive. Engagement is registered only
 * where the configured OAuth app already requests the scopes it needs:
 * LinkedIn needs r_member_postAnalytics/r_member_social, and Facebook and
 * Instagram comment reads/replies need pages_manage_engagement /
 * instagram_manage_comments, which the Meta app does not request yet.
 */
const DIRECT_ADAPTERS: Partial<Record<Platform, DirectAdapterPair>> = {
  facebook: { publish: metaAdapters.facebook },
  instagram: { publish: metaAdapters.instagram },
  linkedin: { publish: linkedinAdapter },
  threads: { publish: threadsAdapter, engagement: threadsEngagement },
  tiktok: { publish: tiktokAdapter, engagement: tiktokEngagement },
  x: { publish: xAdapter, engagement: xEngagement },
  youtube: { publish: youtubeAdapter, engagement: youtubeEngagement },
};

/** Registers every configured direct adapter under `direct:<platform>`. */
export function registerDirectAdapters(): void {
  for (const platform of PLATFORMS) {
    const adapter = DIRECT_ADAPTERS[platform];
    if (!adapter) continue;
    registerAdapter(`direct:${platform}`, adapter.publish);
    if (adapter.engagement) registerEngagementAdapter(`direct:${platform}`, adapter.engagement);
  }
}
