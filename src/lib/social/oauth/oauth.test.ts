import type { SQL } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { querySql } from "@/lib/db/test-query";
import { getSecret } from "@/lib/secrets";
import { PLATFORMS } from "../types";
import { buildAuthorizeUrl, DIRECT_PROVIDERS, type DirectProviderConfig } from "./config";
import { challengeFor, newCodeVerifier } from "./pkce";
import { consumeState, newState } from "./state";
import { exchangeCode, refreshAccessToken } from "./tokens";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/secrets", () => ({ getSecret: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const config: DirectProviderConfig = {
  authUrl: "https://auth.example/authorize",
  tokenUrl: "https://auth.example/token",
  scopes: ["a", "b"],
  clientIdKey: "x_client_id",
  clientSecretKey: "x_client_secret",
  pkce: true,
};

describe("authorize URL", () => {
  it("builds an authorize URL with state, scopes and PKCE", () => {
    const url = new URL(buildAuthorizeUrl(config, { state: "s1", redirectUri: "https://app.example/cb", codeChallenge: "challenge" }));
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("s1");
    expect(url.searchParams.get("scope")).toBe("a b");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe("challenge");
  });

  it("joins scopes with the separator each provider expects", () => {
    const space = new URL(buildAuthorizeUrl(DIRECT_PROVIDERS.x, { state: "s1", redirectUri: "https://app.example/cb" }));
    expect(space.searchParams.get("scope")).toBe(DIRECT_PROVIDERS.x.scopes.join(" "));

    for (const platform of ["tiktok", "facebook", "instagram", "threads"] as const) {
      const comma = new URL(buildAuthorizeUrl(DIRECT_PROVIDERS[platform], { state: "s1", redirectUri: "https://app.example/cb" }));
      expect(comma.searchParams.get("scope")).toBe(DIRECT_PROVIDERS[platform].scopes.join(","));
    }
  });

  it("adds the client id under the provider's parameter name", () => {
    const url = new URL(buildAuthorizeUrl(config, { state: "s1", redirectUri: "https://app.example/cb", clientId: "client" }));
    expect(url.searchParams.get("client_id")).toBe("client");
    expect(url.searchParams.has("code_challenge")).toBe(false);

    const tiktok = new URL(buildAuthorizeUrl(DIRECT_PROVIDERS.tiktok, { state: "s1", redirectUri: "https://app.example/cb", clientId: "client" }));
    expect(tiktok.searchParams.get("client_key")).toBe("client");
    expect(tiktok.searchParams.has("client_id")).toBe(false);
  });

  it("configures every platform with endpoints, scopes and credentials", () => {
    expect(Object.keys(DIRECT_PROVIDERS).sort()).toEqual([...PLATFORMS].sort());
    for (const platform of PLATFORMS) {
      const provider = DIRECT_PROVIDERS[platform];
      expect(provider.scopes.length).toBeGreaterThan(0);
      expect(provider.authUrl).toMatch(/^https:\/\//);
      expect(provider.tokenUrl).toMatch(/^https:\/\//);
    }
    expect(DIRECT_PROVIDERS.x.pkce).toBe(true);
    expect(DIRECT_PROVIDERS.youtube.clientIdKey).toBe("google_client_id");
    expect(DIRECT_PROVIDERS.facebook.clientIdKey).toBe("meta_app_id");
    expect(DIRECT_PROVIDERS.instagram.clientIdKey).toBe("meta_app_id");
    expect(DIRECT_PROVIDERS.threads.clientIdKey).toBe("meta_app_id");
  });
});

describe("PKCE", () => {
  it("derives the S256 challenge", () => {
    expect(challengeFor("verifier")).toBe("iMnq5o6zALKXGivsnlom_0F5_WYda32GHkxlV7mq7hQ");
  });

  it("creates a fresh RFC 7636 verifier", () => {
    const verifier = newCodeVerifier();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newCodeVerifier()).not.toBe(verifier);
  });
});

describe("OAuth state", () => {
  const ADMIN = "11111111-1111-4111-8111-111111111111";

  function dbForNewState() {
    const pruneWhere = vi.fn<(predicate: SQL) => Promise<void>>(() => Promise.resolve());
    const deleteFn = vi.fn(() => ({ where: pruneWhere }));
    const values = vi.fn<(row: Record<string, unknown>) => Promise<void>>(() => Promise.resolve());
    const insert = vi.fn(() => ({ values }));
    vi.mocked(getDb).mockReturnValue({ delete: deleteFn, insert } as never);
    return { deleteFn, pruneWhere, insert, values };
  }

  function dbForConsume(rows: { codeVerifier: string | null }[]) {
    const returning = vi.fn<(columns: Record<string, unknown>) => Promise<{ codeVerifier: string | null }[]>>(
      () => Promise.resolve(rows),
    );
    const where = vi.fn<(predicate: SQL) => { returning: typeof returning }>(() => ({ returning }));
    const deleteFn = vi.fn(() => ({ where }));
    vi.mocked(getDb).mockReturnValue({ delete: deleteFn } as never);
    return { deleteFn, where, returning };
  }

  it("prunes expired states and stores a ten-minute state bound to platform, admin and verifier", async () => {
    const now = new Date("2026-12-09T10:00:00Z").getTime();
    vi.spyOn(Date, "now").mockReturnValue(now);
    const db = dbForNewState();

    const state = await newState("x", ADMIN, "verifier");

    expect(state).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(db.values).toHaveBeenCalledWith({
      state,
      platform: "x",
      admin_user_id: ADMIN,
      code_verifier: "verifier",
      expires_at: new Date(now + 10 * 60 * 1000).toISOString(),
    });
    const prune = querySql(db.pruneWhere.mock.calls[0][0]);
    expect(prune.sql).toContain('"social_oauth_states"."expires_at" <= now()');
  });

  it("stores a null verifier when the provider needs no PKCE", async () => {
    const db = dbForNewState();
    await newState("linkedin", ADMIN);
    expect(db.values).toHaveBeenCalledWith(expect.objectContaining({ platform: "linkedin", code_verifier: null }));
  });

  it("reports a generic error when the state cannot be stored", async () => {
    const db = dbForNewState();
    db.values.mockRejectedValueOnce(new Error("db down with details"));
    await expect(newState("x", ADMIN)).rejects.toThrow("Could not start sign-in. Try again.");
  });

  it("consumes a state once, with platform, admin and expiry predicates", async () => {
    const db = dbForConsume([{ codeVerifier: "verifier" }]);
    await expect(consumeState("state-1", "x", ADMIN)).resolves.toEqual({ codeVerifier: "verifier" });
    const consumed = querySql(db.where.mock.calls[0][0]);
    expect(consumed.sql).toContain('"social_oauth_states"."state" = $1');
    expect(consumed.sql).toContain('"social_oauth_states"."platform" = $2');
    expect(consumed.sql).toContain('"social_oauth_states"."admin_user_id" = $3');
    expect(consumed.sql).toContain('"social_oauth_states"."expires_at" > now()');
    expect(consumed.params).toEqual(["state-1", "x", ADMIN]);
  });

  it("returns null when the state was already used, expired or belongs to someone else", async () => {
    dbForConsume([]);
    await expect(consumeState("state-1", "x", ADMIN)).resolves.toBeNull();
  });

  it("keeps a null verifier for a consumed state", async () => {
    dbForConsume([{ codeVerifier: null }]);
    await expect(consumeState("state-1", "youtube", ADMIN)).resolves.toEqual({ codeVerifier: null });
  });
});

describe("token exchange and refresh", () => {
  function secrets(values: Record<string, string>) {
    vi.mocked(getSecret).mockImplementation(async (key) => values[key] ?? null);
  }

  function stubFetch(response: Response) {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(response);
    vi.stubGlobal("fetch", fetchFn);
    return fetchFn;
  }

  it("exchanges a code with the PKCE verifier and normalizes the token set", async () => {
    secrets({ x_client_id: "client-id", x_client_secret: "client-secret" });
    const fetchFn = stubFetch(Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 7200 }));

    await expect(exchangeCode(config, { code: "code-1", redirectUri: "https://app.example/cb", codeVerifier: "verifier" }))
      .resolves.toEqual({ access_token: "access", refresh_token: "refresh", expires_in: 7200 });

    expect(fetchFn).toHaveBeenCalledOnce();
    const [url, request] = fetchFn.mock.calls[0];
    expect(url).toBe(config.tokenUrl);
    expect(request?.method).toBe("POST");
    expect(new Headers(request?.headers).get("content-type")).toBe("application/x-www-form-urlencoded");
    const body = new URLSearchParams(String(request?.body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("code-1");
    expect(body.get("redirect_uri")).toBe("https://app.example/cb");
    expect(body.get("code_verifier")).toBe("verifier");
    expect(body.get("client_id")).toBe("client-id");
    expect(body.get("client_secret")).toBe("client-secret");
  });

  it("refreshes with the refresh-token grant and keeps a rotated refresh token", async () => {
    secrets({ x_client_id: "client-id", x_client_secret: "client-secret" });
    const fetchFn = stubFetch(Response.json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }));

    await expect(refreshAccessToken(config, "old-refresh")).resolves.toEqual({
      access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600,
    });
    const body = new URLSearchParams(String(fetchFn.mock.calls[0][1]?.body));
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("old-refresh");
  });

  it("uses client_key for TikTok", async () => {
    const tiktok = DIRECT_PROVIDERS.tiktok;
    secrets({ [tiktok.clientIdKey]: "tt-key", [tiktok.clientSecretKey]: "tt-secret" });
    const fetchFn = stubFetch(Response.json({ access_token: "access" }));
    await exchangeCode(tiktok, { code: "code", redirectUri: "https://app.example/cb" });
    const body = new URLSearchParams(String(fetchFn.mock.calls[0][1]?.body));
    expect(body.get("client_key")).toBe("tt-key");
    expect(body.has("client_id")).toBe(false);
  });

  it("normalizes a form-encoded token response", async () => {
    secrets({ x_client_id: "client-id", x_client_secret: "client-secret" });
    stubFetch(new Response("access_token=form-access&expires_in=3600", {
      headers: { "content-type": "application/x-www-form-urlencoded" },
    }));
    await expect(refreshAccessToken(config, "refresh")).resolves.toEqual({ access_token: "form-access", expires_in: 3600 });
  });

  it("maps a rejected exchange to a generic error without leaking provider details", async () => {
    secrets({ x_client_id: "client-id", x_client_secret: "client-secret" });
    stubFetch(Response.json({ error: "invalid_grant", error_description: "secret-ish detail" }, { status: 400 }));
    const error = await exchangeCode(config, { code: "code", redirectUri: "https://app.example/cb" }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("Could not complete sign-in. Try again.");
    expect((error as Error).message).not.toContain("invalid_grant");
  });

  it("maps a rejected refresh to the same generic error", async () => {
    secrets({ x_client_id: "client-id", x_client_secret: "client-secret" });
    stubFetch(Response.json({ error: "invalid_grant" }, { status: 401 }));
    await expect(refreshAccessToken(config, "refresh")).rejects.toThrow("Could not complete sign-in. Try again.");
  });

  it("rejects a success response without an access token", async () => {
    secrets({ x_client_id: "client-id", x_client_secret: "client-secret" });
    stubFetch(Response.json({ expires_in: 3600 }));
    await expect(exchangeCode(config, { code: "code", redirectUri: "https://app.example/cb" }))
      .rejects.toThrow("Could not complete sign-in. Try again.");
  });

  it("asks for credentials before calling the provider", async () => {
    secrets({});
    const fetchFn = stubFetch(Response.json({ access_token: "access" }));
    await expect(exchangeCode(config, { code: "code", redirectUri: "https://app.example/cb" }))
      .rejects.toThrow("Save this network's client ID and secret under Settings first.");
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
