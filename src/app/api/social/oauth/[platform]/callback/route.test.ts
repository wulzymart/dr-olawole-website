import { afterEach, beforeEach, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getSessionUser: vi.fn(), isBootstrapAdmin: vi.fn() }));
const oauth = vi.hoisted(() => ({
  consumeState: vi.fn(),
  exchangeCode: vi.fn(),
  fetchAccountIdentity: vi.fn(),
  upsertDirectAccount: vi.fn(),
}));

vi.mock("@/lib/auth", () => auth);
vi.mock("@/lib/social/oauth/state", () => ({ consumeState: oauth.consumeState }));
vi.mock("@/lib/social/oauth/tokens", () => ({ exchangeCode: oauth.exchangeCode }));
vi.mock("@/lib/social/oauth/identity", () => ({ fetchAccountIdentity: oauth.fetchAccountIdentity }));
vi.mock("@/lib/social/accounts", () => ({ upsertDirectAccount: oauth.upsertDirectAccount }));
vi.mock("server-only", () => ({}));

const { GET } = await import("./route");

const ORIGIN = "https://studio.example";
const ADMIN = "11111111-1111-4111-8111-111111111111";

function call(platform: string, query = "code=code-1&state=state-1"): Promise<Response> {
  const request = new Request(`${ORIGIN}/api/social/oauth/${platform}/callback?${query}`);
  return GET(request, {
    params: Promise.resolve({ platform }),
  } as RouteContext<"/api/social/oauth/[platform]/callback">);
}

function location(response: Response): URL {
  const value = response.headers.get("location");
  expect(value).toBeTruthy();
  return new URL(value ?? "");
}

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
  auth.getSessionUser.mockResolvedValue({ id: ADMIN, emailVerified: true });
  auth.isBootstrapAdmin.mockResolvedValue(true);
  oauth.consumeState.mockResolvedValue({ codeVerifier: null });
  oauth.exchangeCode.mockResolvedValue({ access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 3600 });
  oauth.fetchAccountIdentity.mockResolvedValue({
    externalId: "acct-1",
    displayName: "Studio",
    username: "studio",
    avatarUrl: null,
  });
  oauth.upsertDirectAccount.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it("rejects a request without a session", async () => {
  auth.getSessionUser.mockResolvedValue(null);
  expect((await call("x")).status).toBe(401);
  expect(oauth.consumeState).not.toHaveBeenCalled();
});

it("rejects a signed-in non-admin", async () => {
  auth.isBootstrapAdmin.mockResolvedValue(false);
  expect((await call("x")).status).toBe(403);
});

it("returns 404 for an unknown platform", async () => {
  expect((await call("myspace")).status).toBe(404);
  expect(oauth.consumeState).not.toHaveBeenCalled();
});

it("redirects with a connect error and never exchanges an invalid state", async () => {
  oauth.consumeState.mockResolvedValue(null);

  const response = await call("x");

  expect(response.status).toBe(307);
  expect(location(response).searchParams.get("connectError")).toBe("x");
  expect(oauth.exchangeCode).not.toHaveBeenCalled();
  expect(oauth.upsertDirectAccount).not.toHaveBeenCalled();
});

it("exchanges the code, stores the account and redirects without tokens", async () => {
  oauth.consumeState.mockResolvedValue({ codeVerifier: "verifier" });

  const response = await call("x");

  expect(response.status).toBe(307);
  const redirect = location(response);
  expect(redirect.pathname).toBe("/dashboard/social/accounts");
  expect(redirect.searchParams.get("connected")).toBe("x");

  const raw = response.headers.get("location") ?? "";
  expect(raw).not.toContain("access-secret");
  expect(raw).not.toContain("refresh-secret");
  expect(raw).not.toContain("code-1");

  expect(oauth.consumeState).toHaveBeenCalledWith("state-1", "x", ADMIN);

  expect(oauth.exchangeCode).toHaveBeenCalledWith(
    expect.objectContaining({ pkce: true }),
    { code: "code-1", redirectUri: `${ORIGIN}/api/social/oauth/x/callback`, codeVerifier: "verifier" },
  );
  expect(oauth.upsertDirectAccount).toHaveBeenCalledWith({
    platform: "x",
    externalId: "acct-1",
    displayName: "Studio",
    username: "studio",
    avatarUrl: null,
    accessToken: "access-secret",
    refreshToken: "refresh-secret",
    expiresAt: expect.any(String),
  });
});

it("stores the Meta Page token instead of the exchanged user token", async () => {
  oauth.fetchAccountIdentity.mockResolvedValue({
    externalId: "page-1",
    displayName: "My page",
    username: "mypage",
    avatarUrl: null,
    accessToken: "page-token",
  });

  const response = await call("facebook");

  expect(oauth.upsertDirectAccount).toHaveBeenCalledWith(expect.objectContaining({
    platform: "facebook",
    externalId: "page-1",
    accessToken: "page-token",
  }));
  expect(oauth.upsertDirectAccount).not.toHaveBeenCalledWith(expect.objectContaining({ accessToken: "access-secret" }));
  const raw = response.headers.get("location") ?? "";
  expect(raw).not.toContain("page-token");
  expect(raw).not.toContain("access-secret");
});

it("fails cleanly when the token exchange fails", async () => {
  oauth.exchangeCode.mockRejectedValue(new Error("provider said no"));

  const response = await call("x");

  expect(location(response).searchParams.get("connectError")).toBe("x");
  expect(oauth.upsertDirectAccount).not.toHaveBeenCalled();
});

it("fails cleanly when the account identity cannot be resolved", async () => {
  oauth.fetchAccountIdentity.mockRejectedValue(new Error("no identity"));

  const response = await call("x");

  expect(location(response).searchParams.get("connectError")).toBe("x");
  expect(oauth.upsertDirectAccount).not.toHaveBeenCalled();
});
