import type { Platform, TargetKind } from "../../../types";
import type { PublishMapping } from "./types";
import { facebook } from "./facebook";
import { instagram } from "./instagram";
import { linkedin } from "./linkedin";
import { threads } from "./threads";
import { tiktok } from "./tiktok";
import { x } from "./x";
import { youtube } from "./youtube";

/** Publish mappings per platform and target kind, filled in as platforms ship. */
export const MAPPINGS: Record<Platform, Partial<Record<TargetKind, PublishMapping>>> = {
  youtube,
  facebook,
  instagram,
  linkedin,
  tiktok,
  x,
  threads,
};
