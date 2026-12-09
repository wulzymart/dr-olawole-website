/**
 * A stored permalink as a safe href, or null when it is missing or not an
 * absolute http(s) URL. Stored platform data is untrusted: a `javascript:`,
 * `data:` or `file:` URL must never reach an anchor's href.
 */
export function safeExternalHref(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}
