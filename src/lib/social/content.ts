import { PLATFORM_LABELS, PLATFORM_LIMITS, supports, textLimit } from "./platforms";
import type { Platform, TargetKind } from "./types";

export interface TargetContent {
  content: string;
}

export interface TargetMedia {
  kind: "image" | "video";
}

export interface ValidateTargetInput {
  platform: Platform;
  kind: TargetKind;
  text: string;
  media: TargetMedia[];
}

const VIDEO_KINDS: ReadonlySet<TargetKind> = new Set(["story", "reel", "short", "video"]);

/** Kinds that need at least one image or video (Instagram feed items). */
const ANY_MEDIA_KINDS: Partial<Record<Platform, TargetKind[]>> = {
  instagram: ["post", "carousel"],
};

/** Kinds whose mapping uploads photos, so a video alone is not enough. */
const IMAGE_KINDS: Partial<Record<Platform, TargetKind[]>> = {
  tiktok: ["post", "carousel"],
};

function plural(kind: TargetKind): string {
  return kind === "story" ? "stories" : `${kind}s`;
}

export function resolveTargetContent(master: string, target: TargetContent): string {
  return target.content.trim() || master.trim();
}

export function validateTarget(input: ValidateTargetInput): string[] {
  const issues: string[] = [];
  const label = PLATFORM_LABELS[input.platform];

  if (!supports(input.platform, input.kind)) {
    issues.push(`${label} does not support ${plural(input.kind)}.`);
  }

  const limit = textLimit(input.platform);
  if (input.text.length > limit) {
    issues.push(`${label} allows ${limit} characters; this is ${input.text.length}.`);
  }

  if (VIDEO_KINDS.has(input.kind) && !input.media.some((item) => item.kind === "video")) {
    issues.push(`${label} ${plural(input.kind)} need a video.`);
  }

  if (ANY_MEDIA_KINDS[input.platform]?.includes(input.kind) && input.media.length === 0) {
    issues.push(`${label} ${plural(input.kind)} need an image or video.`);
  }

  if (IMAGE_KINDS[input.platform]?.includes(input.kind) && !input.media.some((item) => item.kind === "image")) {
    issues.push(`${label} ${plural(input.kind)} need an image.`);
  }

  const images = input.media.filter((item) => item.kind === "image").length;
  const maxImages = PLATFORM_LIMITS[input.platform].images;
  if (images > maxImages) {
    issues.push(`${label} allows ${maxImages} image${maxImages === 1 ? "" : "s"}; this is ${images}.`);
  }

  if (input.media.some((item) => item.kind === "video") && !PLATFORM_LIMITS[input.platform].video) {
    issues.push(`${label} does not support video.`);
  }

  return issues;
}

const THREAD_SPLITTERS: ((text: string) => string[])[] = [
  (text) => text.split(/\n\s*\n/),
  (text) => text.split(/(?<=[.!?])\s+/),
  (text) => text.split(/\s+/),
];

export function splitThread(text: string, limit = 280): string[] {
  if (limit < 1) return [];

  const parts: string[] = [];
  let current = "";

  const flush = () => {
    if (current) parts.push(current);
    current = "";
  };

  const add = (unit: string, level: number): void => {
    const piece = unit.trim();
    if (!piece) return;

    const candidate = current ? `${current} ${piece}` : piece;
    if (candidate.length <= limit) {
      current = candidate;
      return;
    }

    flush();
    if (piece.length <= limit) {
      current = piece;
      return;
    }

    if (level < THREAD_SPLITTERS.length) {
      for (const child of THREAD_SPLITTERS[level](piece)) add(child, level + 1);
      return;
    }

    let rest = piece;
    while (rest.length > limit) {
      parts.push(rest.slice(0, limit));
      rest = rest.slice(limit);
    }
    current = rest;
  };

  for (const paragraph of THREAD_SPLITTERS[0](text)) add(paragraph, 1);
  flush();
  return parts;
}
