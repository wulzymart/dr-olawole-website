import "server-only";
import type { Platform } from "../types";
import { registerBuiltInEngagementAdapters } from "./composio/engagement/adapter";
import { registerDirectAdapters } from "./direct/registry";
import { getEngagementAdapter } from "./registry";
import type { EngagementAdapter } from "./types";

/**
 * The engagement adapter for a provider/platform pair, with every built-in
 * installed first. Engagement entry points use this instead of the bare
 * registry: direct adapters are otherwise only installed by a publish run.
 * Both registrars are idempotent, so calling this per lookup is safe.
 */
export function engagementAdapterFor(
  provider: "composio" | "direct",
  platform: Platform,
): EngagementAdapter | null {
  registerBuiltInEngagementAdapters();
  registerDirectAdapters();
  return getEngagementAdapter(provider, platform);
}
