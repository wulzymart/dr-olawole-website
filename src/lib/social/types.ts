export const PLATFORMS = [
  "youtube",
  "facebook",
  "instagram",
  "linkedin",
  "tiktok",
  "x",
  "threads",
] as const;

export type Platform = (typeof PLATFORMS)[number];

export const TARGET_KINDS = [
  "post",
  "story",
  "reel",
  "short",
  "video",
  "thread",
  "carousel",
  "document",
] as const;

export type TargetKind = (typeof TARGET_KINDS)[number];

export type PostStatus =
  | "idea"
  | "draft"
  | "ready"
  | "scheduled"
  | "publishing"
  | "published"
  | "partially_published"
  | "failed"
  | "cancelled";

export type TargetStatus =
  | "draft"
  | "scheduled"
  | "publishing"
  | "published"
  | "failed"
  | "skipped"
  | "cancelled";

export type AccountStatus = "connected" | "expired" | "error" | "disabled";
