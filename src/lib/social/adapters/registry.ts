import type { Platform } from "../types";
import type { PublishAdapter } from "./types";

const adapters = new Map<string, PublishAdapter>();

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
