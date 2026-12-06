import { afterEach, expect, it, vi } from "vitest";
import {
  fetchKeywordCountries,
  fetchRelatedKeywords,
  isKeywordResearchConfigured,
  KeywordResearchError,
} from "./free-provider";

vi.mock("server-only", () => ({}));

const base = "https://sidecar.example";

function sidecar(handler: (url: string, init: RequestInit) => Response) {
  vi.stubEnv("KEYWORD_SIDECAR_URL", base);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => handler(url, init)));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("is configured when a sidecar URL is set", () => {
  vi.stubEnv("KEYWORD_SIDECAR_URL", "http://127.0.0.1:1");
  expect(isKeywordResearchConfigured()).toBe(true);
  vi.stubEnv("KEYWORD_SIDECAR_URL", "");
  expect(isKeywordResearchConfigured()).toBe(false);
});

it("surfaces an unreachable sidecar as a 503", async () => {
  vi.stubEnv("KEYWORD_SIDECAR_URL", "http://127.0.0.1:1");
  await expect(fetchKeywordCountries()).rejects.toMatchObject({ status: 503 });
  await expect(fetchKeywordCountries()).rejects.toBeInstanceOf(KeywordResearchError);
});

const catalogue = {
  countries: [
    { name: "United States", code: "US", iso: "USA", languages: [{ code: "en", name: "English" }] },
    { name: "Nigeria", code: "NG", iso: "NGA",
      languages: [{ code: "en", name: "English" }, { code: "fr", name: "French" }] },
  ],
};
const pack = (code: string) => (code.charCodeAt(0) << 8) | code.charCodeAt(1);
const nigeria = { country: "Nigeria", countryCode: pack("NG"), language: "English", languageCode: "en" };

function ideasTrends(handler?: (url: string) => Response) {
  return (url: string, init: RequestInit) => {
    if (handler) return handler(url);
    if (url.startsWith(`${base}/catalogue`)) return Response.json(catalogue);
    if (url.startsWith(`${base}/ideas`)) {
      const params = new URL(url).searchParams;
      expect(params.get("gl")).toBe("NG");
      expect(params.get("hl")).toBe("en");
      expect(params.get("seed")).toBe("sleep health");
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer fixture-token");
      return Response.json({ seed: "sleep health", gl: "NG", hl: "en", ideas: [
        { keyword: "sleep health", score: 20 },
        { keyword: "sleep health tips", score: 10 },
      ] });
    }
    if (url.startsWith(`${base}/trends`)) {
      const params = new URL(url).searchParams;
      expect(params.get("geo")).toBe("NG");
      return Response.json({ geo: "NG", interest: [
        { keyword: "sleep health", interest: 72, rising: ["sleep hygiene"] },
        { keyword: "sleep health tips", interest: 41, rising: [] },
      ] });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}

it("maps the sidecar catalogue to alphabetized countries with numeric codes", async () => {
  sidecar(ideasTrends());
  await expect(fetchKeywordCountries()).resolves.toEqual([
    { name: "Nigeria", code: pack("NG"), iso: "NGA",
      languages: [{ code: "en", name: "English" }, { code: "fr", name: "French" }] },
    { name: "United States", code: pack("US"), iso: "USA", languages: [{ code: "en", name: "English" }] },
  ]);
});

it("joins ideas with trends into metrics with null volume and numeric interest", async () => {
  vi.stubEnv("KEYWORD_SIDECAR_TOKEN", "fixture-token");
  sidecar(ideasTrends());
  await expect(fetchRelatedKeywords("sleep health", nigeria)).resolves.toEqual([
    { keyword: "sleep health", monthlySearches: null, organicDifficulty: null,
      advertiserCompetition: null, competitionLevel: null, adsUpdatedAt: null,
      reportingPeriod: null, trendInterest: 72, rising: ["sleep hygiene"] },
    { keyword: "sleep health tips", monthlySearches: null, organicDifficulty: null,
      advertiserCompetition: null, competitionLevel: null, adsUpdatedAt: null,
      reportingPeriod: null, trendInterest: 41, rising: [] },
  ]);
});

it("rejects unknown markets and propagates sidecar outages", async () => {
  sidecar(ideasTrends());
  await expect(fetchRelatedKeywords("sleep health", { ...nigeria, countryCode: 1 }))
    .rejects.toMatchObject({ status: 400 });
  sidecar(() => new Response(null, { status: 503 }));
  await expect(fetchRelatedKeywords("sleep health", nigeria))
    .rejects.toMatchObject({ status: 503 });
  sidecar(() => new Response(null, { status: 429 }));
  await expect(fetchRelatedKeywords("sleep health", nigeria))
    .rejects.toMatchObject({ status: 429 });
});
