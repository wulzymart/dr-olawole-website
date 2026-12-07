import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setAuthDepsForTest } from "@/lib/api/auth";
import { generateApiKey } from "@/lib/api/keys";

vi.mock("server-only", () => ({}));

const { listAccounts } = vi.hoisted(() => ({ listAccounts: vi.fn() }));
vi.mock("@/lib/social/accounts", () => ({ listAccounts }));

const { key, hash } = generateApiKey();
const context = { params: Promise.resolve({}) };
let scopes: string[] = [];

const request = () => new Request("http://x/api/v1/accounts", { headers: { authorization: `Bearer ${key}` } });

beforeEach(() => {
  vi.clearAllMocks();
  scopes = [];
  setAuthDepsForTest({ lookup: async () => ({ key_hash: hash, scopes, revoked_at: null }) });
});

afterEach(() => setAuthDepsForTest(undefined));

it("requires an API key", async () => {
  const { GET } = await import("./route");
  const response = await GET(new Request("http://x/api/v1/accounts"), context);
  expect(response.status).toBe(401);
});

it("enforces the accounts:read scope before running the handler", async () => {
  scopes = ["calendar:read"];
  const { GET } = await import("./route");
  const response = await GET(request(), context);
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ error: { code: "forbidden" } });
  expect(listAccounts).not.toHaveBeenCalled();
});

it("returns accounts mapped to camelCase without secrets", async () => {
  scopes = ["accounts:read"];
  listAccounts.mockResolvedValue([{
    id: "a1",
    platform: "x",
    provider: "composio",
    connected_account_id: "ca1",
    external_id: "ext1",
    display_name: "Dr X",
    username: "drx",
    avatar_url: null,
    status: "connected",
    capabilities: { post: true },
    access_token_ciphertext: "secret",
    refresh_token_ciphertext: "refresh-secret",
    token_expires_at: null,
    metadata: {},
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
  }]);

  const { GET } = await import("./route");
  const response = await GET(request(), context);

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    accounts: [{
      id: "a1",
      platform: "x",
      provider: "composio",
      displayName: "Dr X",
      username: "drx",
      avatarUrl: null,
      status: "connected",
      capabilities: { post: true },
    }],
  });
});
