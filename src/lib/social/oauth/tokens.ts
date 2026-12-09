import "server-only";
import { getSecret } from "@/lib/secrets";
import { clientIdParam, type DirectProviderConfig } from "./config";

/** The provider fields this app keeps; everything else is dropped. */
export type TokenSet = { access_token: string; refresh_token?: string; expires_in?: number };

const SIGN_IN_ERROR = "Could not complete sign-in. Try again.";
const MISSING_CREDENTIALS = "Save this network's client ID and secret under Settings first.";

async function credentials(config: DirectProviderConfig) {
  const [clientId, clientSecret] = await Promise.all([
    getSecret(config.clientIdKey),
    getSecret(config.clientSecretKey),
  ]);
  if (!clientId || !clientSecret) throw new Error(MISSING_CREDENTIALS);
  return { clientId, clientSecret };
}

/** Some providers answer JSON, Meta answers form-encoded: accept both. */
async function readBody(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? parsed as Record<string, unknown> : {};
  } catch {
    return Object.fromEntries(new URLSearchParams(text));
  }
}

function normalize(body: Record<string, unknown>): TokenSet {
  const { access_token: accessToken, refresh_token: refreshToken, expires_in: expiresIn } = body;
  if (typeof accessToken !== "string" || !accessToken) throw new Error(SIGN_IN_ERROR);
  const tokenSet: TokenSet = { access_token: accessToken };
  if (typeof refreshToken === "string" && refreshToken) tokenSet.refresh_token = refreshToken;
  const seconds = Number(expiresIn);
  if (expiresIn !== undefined && Number.isFinite(seconds) && seconds > 0) tokenSet.expires_in = seconds;
  return tokenSet;
}

/**
 * Posts a form-encoded grant. Provider error bodies are discarded so no
 * token or client secret can reach a log or an error message.
 */
async function requestToken(config: DirectProviderConfig, params: Record<string, string>): Promise<TokenSet> {
  const { clientId, clientSecret } = await credentials(config);
  const res = await fetch(config.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      [clientIdParam(config)]: clientId,
      client_secret: clientSecret,
      ...params,
    }).toString(),
  });
  if (!res.ok) throw new Error(SIGN_IN_ERROR);
  return normalize(await readBody(res));
}

export async function exchangeCode(
  config: DirectProviderConfig,
  input: { code: string; redirectUri: string; codeVerifier?: string },
): Promise<TokenSet> {
  return requestToken(config, {
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
    ...(input.codeVerifier ? { code_verifier: input.codeVerifier } : {}),
  });
}

export async function refreshAccessToken(config: DirectProviderConfig, refreshToken: string): Promise<TokenSet> {
  return requestToken(config, { grant_type: "refresh_token", refresh_token: refreshToken });
}
