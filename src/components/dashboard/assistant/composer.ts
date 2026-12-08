export const COMPOSER_PATH = "/dashboard/social/new";
export const MAX_COMPOSER_BODY = 4000;

/**
 * The composer prefill link for an assistant reply, capped the way the page reads it.
 * The cap counts code points, not UTF-16 units: slicing a surrogate pair in half
 * leaves a lone surrogate that makes encodeURIComponent throw, which would break
 * every render of the conversation.
 */
export function composerHref(content: string): string {
  const capped = Array.from(content).slice(0, MAX_COMPOSER_BODY).join("");
  return `${COMPOSER_PATH}?body=${encodeURIComponent(capped)}`;
}
