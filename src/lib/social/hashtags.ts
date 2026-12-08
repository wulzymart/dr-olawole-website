const MAX_HASHTAGS = 30;
const MAX_HASHTAG_LENGTH = 60;

/**
 * Cleans a list of hashtags: trims, strips leading `#`s, removes internal
 * whitespace, drops empties and over-long tokens, de-duplicates
 * case-insensitively keeping the first spelling, re-prefixes `#`, and caps the
 * list at 30.
 *
 * This module stays free of server imports so the composer's client
 * components and the server-side library service share one implementation.
 */
export function normalizeHashtags(tags: string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim().replace(/^#+/, "").replace(/\s+/gu, "");
    if (!tag || tag.length > MAX_HASHTAG_LENGTH) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(`#${tag}`);
    if (normalized.length === MAX_HASHTAGS) break;
  }
  return normalized;
}
