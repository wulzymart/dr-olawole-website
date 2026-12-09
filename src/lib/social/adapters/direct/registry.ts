import { PLATFORMS, type Platform } from "../../types";
import { registerAdapter, registerEngagementAdapter } from "../registry";
import type { EngagementAdapter, PublishAdapter } from "../types";
import { linkedinAdapter, linkedinEngagement } from "./linkedin";
import { youtubeAdapter, youtubeEngagement } from "./youtube";

/** One platform's direct publish and engagement adapters. */
export interface DirectAdapterPair {
  publish: PublishAdapter;
  engagement: EngagementAdapter;
}

/**
 * The direct adapters that ship today, keyed by platform. Each per-platform
 * module adds its pair here; a platform without one keeps using the Composio
 * wildcard, so registration stays additive.
 */
const DIRECT_ADAPTERS: Partial<Record<Platform, DirectAdapterPair>> = {
  linkedin: { publish: linkedinAdapter, engagement: linkedinEngagement },
  youtube: { publish: youtubeAdapter, engagement: youtubeEngagement },
};

/** Registers every configured direct adapter under `direct:<platform>`. */
export function registerDirectAdapters(): void {
  for (const platform of PLATFORMS) {
    const adapter = DIRECT_ADAPTERS[platform];
    if (!adapter) continue;
    registerAdapter(`direct:${platform}`, adapter.publish);
    registerEngagementAdapter(`direct:${platform}`, adapter.engagement);
  }
}
