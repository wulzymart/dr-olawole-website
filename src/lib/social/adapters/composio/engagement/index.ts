import { facebook, instagram } from "./meta";
import { threads } from "./threads";
import { tiktok } from "./tiktok";
import type { InsightMappings } from "./types";
import { x } from "./x";
import { youtube } from "./youtube";

/** Analytics mappings per platform and target kind, filled in as platforms ship. */
export const INSIGHT_MAPPINGS: InsightMappings = {
  youtube,
  facebook,
  instagram,
  linkedin: {},
  tiktok,
  x,
  threads,
};

export { ACCOUNT_INSIGHT_MAPPINGS } from "./account";
export { HISTORY_MAPPINGS } from "./history";
export { INBOX_MAPPINGS } from "./inbox";
