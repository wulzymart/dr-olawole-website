import "server-only";
import { parseHttpOrigin } from "./http-origin";

export function siteUrl(): string {
  if (process.env.SITE_URL) {
    const origin = parseHttpOrigin(process.env.SITE_URL);
    if (!origin) {
      throw new Error("Set SITE_URL to the canonical HTTP(S) origin without credentials, path, query or fragment.");
    }
    return origin;
  }

  return parseHttpOrigin(process.env.BETTER_AUTH_URL)
    ?? parseHttpOrigin(process.env.NEXT_PUBLIC_SITE_URL)
    ?? "http://localhost:3000";
}
