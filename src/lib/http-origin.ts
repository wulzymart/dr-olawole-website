export function parseHttpOrigin(value: string | undefined): string | undefined {
  // Check the original value because URL normalization can erase path
  // segments, empty credentials and empty query or fragment delimiters.
  if (!value || value !== value.trim() || !/^https?:\/\/[^/\\?#@\s]+\/?$/i.test(value) || !URL.canParse(value)) return;
  return new URL(value).origin;
}
