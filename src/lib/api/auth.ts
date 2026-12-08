import "server-only";
import { eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { apiKeys } from "@/lib/db/schema";
import { apiError, ApiHttpError } from "./http";
import { parseApiKey, verifyApiKey, type ApiKeyRow } from "./keys";
import { rateLimit } from "./rate-limit";
import type { Scope } from "./scopes";

/** What a request may do once its key has been verified. */
export type ApiContext = {
  keyId: string;
  prefix: string;
  scopes: Scope[];
  ip: string | null;
};

/**
 * A key row plus the fields the wrapper uses for identity and usage
 * throttling. `last_used_at` is optional: a lookup that omits it (test
 * doubles) simply has nothing to throttle against.
 */
type AuthKeyRow = ApiKeyRow & {
  id?: string;
  prefix?: string;
  last_used_at?: string | null;
};

export type ApiKeyLookup = (prefix: string) => Promise<AuthKeyRow | null>;
/** Records that a key was used; the caller has already decided it is due. */
export type ApiKeyTouch = (keyId: string) => Promise<void>;
export type AuthDeps = { lookup?: ApiKeyLookup; touch?: ApiKeyTouch };

let testDeps: AuthDeps | undefined;

/**
 * Swaps the auth dependencies for route tests. Explicit deps passed to
 * `requireApiKey` still win. Call with no argument to restore the defaults.
 */
export function setAuthDepsForTest(deps?: AuthDeps): void {
  testDeps = deps;
}

const REQUESTS_PER_MINUTE = 60;
const TOUCH_INTERVAL_MS = 60_000;

const dbLookup: ApiKeyLookup = async (prefix) => {
  const [row] = await getDb()
    .select({
      id: apiKeys.id,
      prefix: apiKeys.prefix,
      key_hash: apiKeys.key_hash,
      scopes: apiKeys.scopes,
      revoked_at: apiKeys.revoked_at,
      last_used_at: apiKeys.last_used_at,
    })
    .from(apiKeys)
    .where(eq(apiKeys.prefix, prefix))
    .limit(1);
  return row ?? null;
};

const dbTouch: ApiKeyTouch = async (keyId) => {
  await getDb().update(apiKeys).set({ last_used_at: sql`now()` }).where(eq(apiKeys.id, keyId));
};

function readKey(request: Request): string {
  const authorization = request.headers.get("authorization")?.trim();
  if (authorization) {
    const match = /^Bearer\s+(\S+)$/i.exec(authorization);
    if (match) return match[1];
  }
  const header = request.headers.get("x-api-key")?.trim();
  if (header) return header;
  throw new ApiHttpError(401, "unauthorized", "Send an API key in the Authorization header.");
}

function clientIp(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return request.headers.get("x-real-ip")?.trim() || null;
}

/**
 * Authenticates a request, checks its scope and rate limit, and records usage.
 * `deps` lets route tests swap the database lookup/touch for fakes.
 */
export async function requireApiKey(request: Request, scope?: Scope, deps: AuthDeps = {}): Promise<ApiContext> {
  const authDeps: AuthDeps = { ...testDeps, ...deps };
  const raw = readKey(request);
  const prefix = parseApiKey(raw)?.prefix;
  if (!prefix) {
    throw new ApiHttpError(401, "unauthorized", "The API key is invalid or has been revoked.");
  }

  const row = await (authDeps.lookup ?? dbLookup)(prefix);
  const verified = await verifyApiKey(raw, async () => row);
  if (!verified.ok) {
    throw new ApiHttpError(401, "unauthorized", "The API key is invalid or has been revoked.");
  }
  if (scope && !verified.scopes.includes(scope)) {
    throw new ApiHttpError(403, "forbidden", `This key lacks ${scope}.`, { scope });
  }

  const keyId = row?.id ?? prefix;
  const limit = rateLimit(`key:${keyId}`, REQUESTS_PER_MINUTE);
  if (!limit.ok) {
    throw new ApiHttpError(429, "rate_limited", "Too many requests.", { retryAfter: limit.retryAfter });
  }

  const lastUsedAt = row?.last_used_at;
  if (lastUsedAt !== undefined && (lastUsedAt === null || Date.now() - Date.parse(lastUsedAt) >= TOUCH_INTERVAL_MS)) {
    try {
      await (authDeps.touch ?? dbTouch)(keyId);
    } catch {
      // Usage telemetry must never fail an otherwise valid request.
    }
  }

  return { keyId, prefix: row?.prefix ?? prefix, scopes: verified.scopes, ip: clientIp(request) };
}

/**
 * Runs `handle` behind API-key auth. Known errors become the JSON error
 * envelope; anything unexpected is logged and answered with a generic 500.
 */
export async function withApiKey(
  request: Request,
  scope: Scope | undefined,
  handle: (ctx: ApiContext) => Promise<Response>,
  deps?: AuthDeps,
): Promise<Response> {
  try {
    return await handle(await requireApiKey(request, scope, deps));
  } catch (error) {
    if (error instanceof ApiHttpError) {
      const response = apiError(error.status, error.code, error.message, error.details);
      const retryAfter = (error.details as { retryAfter?: number } | undefined)?.retryAfter;
      if (error.status === 429 && retryAfter !== undefined) {
        response.headers.set("Retry-After", String(retryAfter));
      }
      return response;
    }
    console.error("Unhandled API error:", error);
    return apiError(500, "internal_error", "Something went wrong.");
  }
}
