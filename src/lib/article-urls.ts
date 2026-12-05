import { mediaUrl } from "@/lib/media/types";

export function isLocalAssetUrl(value: string): boolean {
  return /^\/(?![\/\\])/.test(value) && !/[\\\s\x00-\x1f\x7f]/.test(value);
}

export function isHttpsUrl(value: string): boolean {
  if (!/^https:\/\//i.test(value) || /[\\\s\x00-\x1f\x7f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function isArticleImageUrl(value: string): boolean {
  return isLocalAssetUrl(value) || isHttpsUrl(value);
}

export function isArticleLinkUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.startsWith("//") || /[\\\s\x00-\x1f\x7f]/.test(value)) return false;

  const scheme = value.match(/^[a-z][a-z0-9+.-]*:/i)?.[0].toLowerCase();
  if (!scheme) return true;
  if (scheme === "mailto:" || scheme === "tel:") return value.length > scheme.length;
  if (!/^https?:\/\/[^/]/i.test(value)) return false;

  try {
    return Boolean(new URL(value).hostname);
  } catch {
    return false;
  }
}

export function coverImageUrl(post: { cover_media_id: string | null; cover_url: string | null }): string | null {
  if (post.cover_media_id) return mediaUrl(post.cover_media_id);
  return post.cover_url && isArticleImageUrl(post.cover_url) ? post.cover_url : null;
}
