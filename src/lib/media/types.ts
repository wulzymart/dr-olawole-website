export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"] as const;
export const VIDEO_TYPES = ["video/mp4", "video/webm"] as const;
export const MEDIA_TYPES = [...IMAGE_TYPES, ...VIDEO_TYPES] as const;
export const MAX_MEDIA_SIZE = 50 * 1024 * 1024;

export type MediaType = (typeof MEDIA_TYPES)[number];
export type MediaKind = "image" | "video";

export interface MediaItem {
  id: string;
  name: string;
  type: MediaType;
  size: number;
  alt: string;
  url: string;
  createdAt: string;
}

export interface MediaPage {
  items: MediaItem[];
  nextPage: number | null;
}

export function isMediaType(value: string): value is MediaType {
  return MEDIA_TYPES.some((type) => type === value);
}

export function mediaUrl(id: string): string {
  return `/media/${id}`;
}
