import { PLATFORM_LIMITS } from "./platforms";
import type { Platform, TargetKind } from "./types";

/**
 * Kinds a platform advertises but the Composio adapter cannot publish yet.
 * They stay out of the composer so a user cannot schedule a guaranteed failure.
 */
const UNPUBLISHABLE: Partial<Record<Platform, TargetKind[]>> = {
  // The document/carousel tool needs an upload flow this plan does not ship.
  linkedin: ["carousel", "document"],
};

/** The target kinds the composer may offer for a platform. Client-safe. */
export function publishableKinds(platform: Platform): TargetKind[] {
  const omitted = UNPUBLISHABLE[platform] ?? [];
  return PLATFORM_LIMITS[platform].kinds.filter((kind) => !omitted.includes(kind));
}
