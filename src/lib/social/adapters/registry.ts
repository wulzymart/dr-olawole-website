import type { Platform } from "../types";
import type { EngagementAdapter, PublishAdapter } from "./types";

const adapters = new Map<string, PublishAdapter>();
const engagementAdapters = new Map<string, EngagementAdapter>();

export function registerAdapter(key: string, adapter: PublishAdapter): void {
  adapters.set(key, adapter);
}

export function getAdapter(
  provider: "composio" | "direct",
  platform: Platform,
): PublishAdapter {
  const adapter = adapters.get(`${provider}:${platform}`) ?? adapters.get(`${provider}:*`);
  if (!adapter) {
    throw new Error(`No publish adapter registered for ${provider}:${platform}.`);
  }
  return adapter;
}

export function resetAdapters(): void {
  adapters.clear();
}

export function registerEngagementAdapter(key: string, adapter: EngagementAdapter): void {
  engagementAdapters.set(key, adapter);
}

export function getEngagementAdapter(
  provider: "composio" | "direct",
  platform: Platform,
): EngagementAdapter | null {
  return engagementAdapters.get(`${provider}:${platform}`) ?? engagementAdapters.get(`${provider}:*`) ?? null;
}

export function resetEngagementAdapters(): void {
  engagementAdapters.clear();
}
