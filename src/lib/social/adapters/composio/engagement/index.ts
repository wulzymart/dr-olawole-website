import { facebook, instagram } from "./meta";
import type { InsightMappings } from "./types";
import { youtube } from "./youtube";

/** Analytics mappings per platform and target kind, filled in as platforms ship. */
export const INSIGHT_MAPPINGS: InsightMappings = {
  youtube,
  facebook,
  instagram,
  linkedin: {},
  tiktok: {},
  x: {},
  threads: {},
};
