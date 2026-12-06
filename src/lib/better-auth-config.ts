import "server-only";
import { parseHttpOrigin } from "./http-origin";

export function getBetterAuthConfig() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("Set BETTER_AUTH_SECRET to at least 32 characters. Generate one with openssl rand -base64 32.");
  }

  const baseURL = parseHttpOrigin(process.env.BETTER_AUTH_URL);
  if (!baseURL) {
    throw new Error("Set BETTER_AUTH_URL to the public HTTP(S) origin without credentials, path, query or fragment.");
  }
  return { secret, baseURL };
}
