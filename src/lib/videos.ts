import { z } from "zod";
import type { ContentPillar, Video, VideoPlatform } from "./types";

export const VIDEO_PLATFORMS = ["youtube", "instagram", "tiktok", "linkedin", "x", "threads", "facebook", "other"] as const satisfies readonly VideoPlatform[];
export const CONTENT_PILLARS = ["everyday", "condition", "family", "navigation", "profession"] as const satisfies readonly ContentPillar[];

export const videoInput = z.object({
  id: z.uuid().optional(),
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().max(600).default(""),
  platform: z.enum(VIDEO_PLATFORMS),
  url: z.url().max(500),
  thumbnail_url: z.url().max(500).or(z.literal("")).nullable().default(null),
  pillar: z.enum(CONTENT_PILLARS).nullable().default(null),
  published_at: z.iso.datetime().or(z.literal("")).nullable().default(null),
  is_featured: z.boolean().default(false),
  is_active: z.boolean().default(true),
  sort_order: z.number().int().min(0).max(9999).default(0),
});

export function youtubeId(url: string): string | null {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  const host = parsed.hostname.replace(/^www\./, "");
  if (host === "youtu.be") return parsed.pathname.slice(1).split("/")[0] || null;
  if (host !== "youtube.com" && host !== "m.youtube.com") return null;
  if (parsed.pathname === "/watch") return parsed.searchParams.get("v");
  const match = parsed.pathname.match(/^\/(shorts|embed)\/([^/]+)/);
  return match ? match[2] : null;
}

export function embedFor(platform: VideoPlatform, url: string): { kind: "iframe"; src: string } | { kind: "link" } {
  if (platform !== "youtube") return { kind: "link" };
  const id = youtubeId(url);
  return id ? { kind: "iframe", src: `https://www.youtube-nocookie.com/embed/${id}` } : { kind: "link" };
}

export function videoJsonLd(videos: Video[]) {
  const mainEntity = videos
    .filter((v) => v.thumbnail_url && v.published_at)
    .map((v) => ({
      "@type": "VideoObject",
      name: v.title,
      description: v.description,
      thumbnailUrl: v.thumbnail_url,
      uploadDate: v.published_at,
      contentUrl: v.url,
      embedUrl: v.url,
    }));
  return { "@context": "https://schema.org", "@type": "ItemList", mainEntity };
}
