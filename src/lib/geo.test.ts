import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveVisitorCountry } from "./geo";

vi.mock("server-only", () => ({}));

/** Headers backed by a plain object, so tests control every value. */
function headersOf(values: Record<string, string> = {}) {
  const lower = new Map(Object.entries(values).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name: string): string | null => lower.get(name.toLowerCase()) ?? null } as Headers;
}

const GEO_URL = "https://geo.example.com/country?ip={ip}";

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  process.env.GEOIP_LOOKUP_URL = GEO_URL;
  delete process.env.GEO_DEFAULT_COUNTRY;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("resolveVisitorCountry", () => {
  it("prefers the Vercel edge header", async () => {
    await expect(
      resolveVisitorCountry(headersOf({ "x-vercel-ip-country": "GB", "x-forwarded-for": "8.8.8.8" })),
    ).resolves.toBe("GB");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("falls through Cloudflare then x-country-code headers in order", async () => {
    await expect(resolveVisitorCountry(headersOf({ "cf-ipcountry": "us" }))).resolves.toBe("US");
    await expect(resolveVisitorCountry(headersOf({ "x-country-code": "gh" }))).resolves.toBe("GH");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses GEO_DEFAULT_COUNTRY before any IP lookup", async () => {
    process.env.GEO_DEFAULT_COUNTRY = "ng";
    await expect(resolveVisitorCountry(headersOf({ "x-forwarded-for": "8.8.8.8" }))).resolves.toBe("NG");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("looks up the client IP when no header or override is set", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response("GB", { status: 200 }));
    await expect(resolveVisitorCountry(headersOf({ "x-forwarded-for": "8.8.8.8, 1.2.3.4" }))).resolves.toBe("GB");
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://geo.example.com/country?ip=8.8.8.8");
    expect((init?.signal as AbortSignal | undefined)?.aborted).toBe(false);
  });

  it("reads the client IP from x-real-ip when forwarded-for is absent", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response("GH", { status: 200 }));
    await expect(resolveVisitorCountry(headersOf({ "x-real-ip": "5.6.7.8" }))).resolves.toBe("GH");
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe("https://geo.example.com/country?ip=5.6.7.8");
  });

  it("returns empty when there is no client IP to look up", async () => {
    await expect(resolveVisitorCountry(headersOf({}))).resolves.toBe("");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns empty when the lookup endpoint is not configured", async () => {
    delete process.env.GEOIP_LOOKUP_URL;
    await expect(resolveVisitorCountry(headersOf({ "x-forwarded-for": "8.8.8.8" }))).resolves.toBe("");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns empty on lookup failure, non-200, or garbage", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("down"));
    await expect(resolveVisitorCountry(headersOf({ "x-forwarded-for": "1.1.1.1" }))).resolves.toBe("");

    vi.mocked(fetch).mockResolvedValueOnce(new Response("GB", { status: 500 }));
    await expect(resolveVisitorCountry(headersOf({ "x-forwarded-for": "1.1.1.2" }))).resolves.toBe("");

    vi.mocked(fetch).mockResolvedValueOnce(new Response("not-a-country!!", { status: 200 }));
    await expect(resolveVisitorCountry(headersOf({ "x-forwarded-for": "1.1.1.3" }))).resolves.toBe("");
  });

  it("normalises lowercase header values", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response("us", { status: 200 }));
    await expect(resolveVisitorCountry(headersOf({ "x-forwarded-for": "9.9.9.9" }))).resolves.toBe("US");
  });
});
