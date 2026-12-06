import "server-only";
import { parseHttpOrigin } from "./http-origin";

// Better Auth's pinned build defines this value in dist/utils/constants.mjs.
const DEVELOPMENT_SECRET = "better-auth-secret-12345678901234567890";

export function getBetterAuthConfig() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("Set BETTER_AUTH_SECRET to at least 32 characters. Generate one with openssl rand -base64 32.");
  }
  if (secret === DEVELOPMENT_SECRET) {
    throw new Error("BETTER_AUTH_SECRET uses the built-in development secret. Generate a replacement with openssl rand -base64 32.");
  }
  return { secret, baseURL: getBetterAuthOrigin() };
}

export function getBetterAuthOrigin(): string {
  const origin = parseHttpOrigin(process.env.BETTER_AUTH_URL);
  if (!origin) {
    throw new Error("Set BETTER_AUTH_URL to the public HTTP(S) origin without credentials, path, query or fragment.");
  }
  return origin;
}
