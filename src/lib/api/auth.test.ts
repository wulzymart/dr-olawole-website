import { afterEach, expect, it, vi } from "vitest";
import { requireApiKey, setAuthDepsForTest, withApiKey } from "./auth";
import { generateApiKey } from "./keys";

vi.mock("server-only", () => ({}));

afterEach(() => setAuthDepsForTest(undefined));

const bearer = (key: string) => new Request("http://x", { headers: { authorization: `Bearer ${key}` } });

it("rejects missing, malformed and revoked keys", async () => {
  await expect(requireApiKey(new Request("http://x"), undefined, { lookup: async () => null }))
    .rejects.toMatchObject({ status: 401 });
  const { key, hash } = generateApiKey();
  await expect(requireApiKey(new Request("http://x", { headers: { authorization: `Bearer ${key}` } }), undefined, {
    lookup: async () => ({ key_hash: hash, scopes: [], revoked_at: "2026-12-07T00:00:00.000Z" }),
  })).rejects.toMatchObject({ status: 401 });
  await expect(requireApiKey(bearer("not-a-key"), undefined, { lookup: async () => null }))
    .rejects.toMatchObject({ status: 401 });
});

it("enforces scopes", async () => {
  const { key, hash } = generateApiKey();
  const request = bearer(key);
  await expect(requireApiKey(request, "posts:write", {
    lookup: async () => ({ key_hash: hash, scopes: ["posts:read"], revoked_at: null }),
  })).rejects.toMatchObject({ status: 403, code: "forbidden" });
  await expect(requireApiKey(request, "posts:read", {
    lookup: async () => ({ key_hash: hash, scopes: ["posts:read"], revoked_at: null }),
  })).resolves.toMatchObject({ scopes: ["posts:read"] });
});

it("uses test deps but lets explicit deps win", async () => {
  const first = generateApiKey();
  setAuthDepsForTest({ lookup: async () => ({ key_hash: first.hash, scopes: ["posts:read"], revoked_at: null }) });
  await expect(requireApiKey(bearer(first.key), "posts:read")).resolves.toMatchObject({ scopes: ["posts:read"] });

  // If the test lookup won, the second key would fail verification.
  const second = generateApiKey();
  await expect(requireApiKey(bearer(second.key), undefined, {
    lookup: async () => ({ key_hash: second.hash, scopes: [], revoked_at: null }),
  })).resolves.toMatchObject({ scopes: [] });
});

it("accepts an X-API-Key header and reports the client ip", async () => {
  const { key, hash } = generateApiKey();
  const request = new Request("http://x", {
    headers: { "x-api-key": key, "x-forwarded-for": "203.0.113.7, 10.0.0.1" },
  });
  await expect(requireApiKey(request, undefined, {
    lookup: async () => ({ key_hash: hash, scopes: [], revoked_at: null }),
  })).resolves.toMatchObject({ ip: "203.0.113.7" });
});

it("rate limits each key to 60 requests a minute", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-07T12:00:00.000Z"));
  try {
    const { key, hash } = generateApiKey();
    const lookup = async () => ({
      key_hash: hash,
      scopes: [],
      revoked_at: null,
      last_used_at: new Date().toISOString(),
    });
    for (let i = 0; i < 60; i += 1) await requireApiKey(bearer(key), undefined, { lookup });
    await expect(requireApiKey(bearer(key), undefined, { lookup }))
      .rejects.toMatchObject({ status: 429, code: "rate_limited", details: { retryAfter: expect.any(Number) } });

    const response = await withApiKey(bearer(key), undefined, async () => new Response("ok"), { lookup });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
  } finally {
    vi.useRealTimers();
  }
});

it("touches last_used_at at most once a minute", async () => {
  const { key, hash } = generateApiKey();
  const touched: string[] = [];
  const touch = async (keyId: string) => {
    touched.push(keyId);
  };
  const lookup = (lastUsedAt: string | null) => async () => ({
    key_hash: hash,
    scopes: [],
    revoked_at: null,
    last_used_at: lastUsedAt,
  });

  await requireApiKey(bearer(key), undefined, { lookup: lookup(new Date().toISOString()), touch });
  expect(touched).toEqual([]);

  await requireApiKey(bearer(key), undefined, { lookup: lookup(new Date(Date.now() - 61_000).toISOString()), touch });
  expect(touched).toEqual([expect.stringMatching(/^[a-f0-9]{8}$/)]);

  await requireApiKey(bearer(key), undefined, { lookup: lookup(null), touch });
  expect(touched).toHaveLength(2);
});

it("keeps a request working when the last-used touch fails", async () => {
  const { key, hash } = generateApiKey();
  const touch = vi.fn(async () => {
    throw new Error("database unavailable");
  });

  await expect(requireApiKey(bearer(key), undefined, {
    lookup: async () => ({ key_hash: hash, scopes: [], revoked_at: null, last_used_at: null }),
    touch,
  })).resolves.toMatchObject({ scopes: [] });
  expect(touch).toHaveBeenCalledTimes(1);
});

it("converts errors into the API envelope", async () => {
  const { key, hash } = generateApiKey();
  const request = bearer(key);
  const lookup = async () => ({ key_hash: hash, scopes: ["posts:read"], revoked_at: null });

  const unauthorized = await withApiKey(new Request("http://x"), "posts:read", async () => new Response("never"));
  expect(unauthorized.status).toBe(401);

  const forbidden = await withApiKey(request, "posts:write", async () => new Response("never"), { lookup });
  expect(forbidden.status).toBe(403);
  expect(await forbidden.json()).toEqual({
    error: { code: "forbidden", message: "This key lacks posts:write.", details: { scope: "posts:write" } },
  });

  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const failed = await withApiKey(request, "posts:read", async () => {
    throw new Error("boom");
  }, { lookup });
  logged.mockRestore();
  expect(failed.status).toBe(500);
  expect(await failed.json()).toEqual({ error: { code: "internal_error", message: "Something went wrong." } });
});
