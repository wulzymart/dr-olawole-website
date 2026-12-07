import type { Platform, TargetKind } from "./types";

export interface PlatformLimits {
  text: number;
  title: number;
  images: number;
  video: boolean;
  kinds: TargetKind[];
}

export const PLATFORM_LABELS: Record<Platform, string> = {
  youtube: "YouTube",
  facebook: "Facebook",
  instagram: "Instagram",
  linkedin: "LinkedIn",
  tiktok: "TikTok",
  x: "X",
  threads: "Threads",
};

export const PLATFORM_LIMITS: Record<Platform, PlatformLimits> = {
  youtube: { text: 5_000, title: 100, images: 0, video: true, kinds: ["video", "short"] },
  facebook: { text: 63_206, title: 0, images: 10, video: true, kinds: ["post", "story", "reel"] },
  instagram: {
    text: 2_200,
    title: 0,
    images: 10,
    video: true,
    kinds: ["post", "story", "reel", "carousel"],
  },
  linkedin: { text: 3_000, title: 200, images: 9, video: true, kinds: ["post", "carousel", "document"] },
  tiktok: { text: 2_200, title: 2_200, images: 35, video: true, kinds: ["post", "video", "carousel"] },
  x: { text: 280, title: 0, images: 4, video: true, kinds: ["post", "thread"] },
  threads: { text: 500, title: 0, images: 20, video: true, kinds: ["post", "carousel"] },
};

export function supports(platform: Platform, kind: TargetKind): boolean {
  return PLATFORM_LIMITS[platform].kinds.includes(kind);
}

export function textLimit(platform: Platform): number {
  return PLATFORM_LIMITS[platform].text;
}
