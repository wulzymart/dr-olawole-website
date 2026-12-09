import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { challengeFor } from "@/lib/social/oauth/pkce";

const auth = vi.hoisted(() => ({ getSessionUser: vi.fn(), isBootstrapAdmin: vi.fn() }));
const deps = vi.hoisted(() => ({ getSecret: vi.fn(), newState: vi.fn() }));

vi.mock("@/lib/auth", () => auth);
vi.mock("@/lib/secrets", () => ({ getSecret: deps.getSecret }));
vi.mock("@/lib/social/oauth/state", () => ({ newState: deps.newState }));
vi.mock("server-only", () => ({}));

const { GET } = await import("./route");

const ORIGIN = "https://studio.example";
const ADMIN = "11111111-1111-4111-8111-111111111111";

function call(platform: string): Promise<Response> {
  const request = new Request(`${ORIGIN}/api/social/oauth/${platform}`);
  return GET(request, { params: Promise.resolve({ platform }) } as RouteContext<"/api/social/oauth/[platform]">);
}

function location(response: Response): URL {
  const value = response.headers.get("location");
  expect(value).toBeTruthy();
  return new URL(value ?? "");
}

function secrets(values: Record<string, string>) {
  deps.getSecret.mockImplementation(async (key: string) => values[key] ?? null);
}

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
  auth.getSessionUser.mockResolvedValue({ id: ADMIN, emailVerified: true });
  auth.isBootstrapAdmin.mockResolvedValue(true);
  deps.newState.mockResolvedValue("state-1");
  secrets({ x_client_id: "x-client", x_client_secret: "x-secret", google_client_id: "g-client", google_client_secret: "g-secret" });
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it("rejects a request without a session", async () => {
  auth.getSessionUser.mockResolvedValue(null);
  expect((await call("x")).status).toBe(401);
  expect(deps.newState).not.toHaveBeenCalled();
});

it("returns 404 for an unknown platform", async () => {
  expect((await call("myspace")).status).toBe(404);
});

it("redirects with a setup error when the OAuth app is not configured", async () => {
  secrets({});
  const response = await call("x");
  expect(response.status).toBe(307);
  expect(location(response).searchParams.get("connectError")).toBe("x");
  expect(deps.newState).not.toHaveBeenCalled();
});

it("passes the client id and a PKCE challenge for X", async () => {
  const response = await call("x");

  expect(response.status).toBe(307);
  const authorize = location(response);
  expect(authorize.origin).toBe("https://twitter.com");
  expect(authorize.searchParams.get("client_id")).toBe("x-client");
  expect(authorize.searchParams.get("state")).toBe("state-1");
  expect(authorize.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/social/oauth/x/callback`);
  expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");

  const verifier = deps.newState.mock.calls[0][2];
  expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(deps.newState).toHaveBeenCalledWith("x", ADMIN, verifier);
  expect(authorize.searchParams.get("code_challenge")).toBe(challengeFor(verifier));
});

it("stores no PKCE verifier for a provider that does not need one", async () => {
  const response = await call("youtube");

  const authorize = location(response);
  expect(authorize.searchParams.get("client_id")).toBe("g-client");
  expect(authorize.searchParams.has("code_challenge")).toBe(false);
  expect(deps.newState).toHaveBeenCalledWith("youtube", ADMIN, undefined);
});

it("redirects with a setup error when the state cannot be stored", async () => {
  deps.newState.mockRejectedValue(new Error("db down"));
  const response = await call("x");
  expect(location(response).searchParams.get("connectError")).toBe("x");
});
