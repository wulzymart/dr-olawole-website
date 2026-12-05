import { afterEach, expect, it, vi } from "vitest";
import { fetchKeywordCountries, fetchRelatedKeywords } from "./dataforseo";

vi.mock("server-only", () => ({}));

const envelope = (result: unknown) => Response.json({
  status_code: 20000, tasks: [{ status_code: 20000, result }],
});
const nigeria = { country: "Nigeria", countryCode: 2566, language: "English", languageCode: "en" };
const usa = { country: "United States", countryCode: 2840, language: "English", languageCode: "en" };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function provider(handler: (url: string, init: RequestInit) => Response) {
  vi.stubEnv("DATAFORSEO_LOGIN", "fixture-user");
  vi.stubEnv("DATAFORSEO_PASSWORD", "fixture-pass");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => handler(url, init)));
}

it("lists alphabetized countries and only Google-supported languages", async () => {
  provider(() => envelope([
    { location_name: "United States", location_code: 2840, country_iso_code: "US", location_type: "Country",
      available_languages: [{ available_sources: ["bing"], language_code: "en", language_name: "English" }] },
    { location_name: "Nigeria", location_code: 2566, country_iso_code: "NG", location_type: "Country",
      available_languages: [{ available_sources: ["google", "bing"], language_code: "en", language_name: "English" }] },
    { location_name: "Lagos", location_code: 999, country_iso_code: "NG", location_type: "City",
      available_languages: [{ available_sources: ["google"], language_code: "en", language_name: "English" }] },
    { location_name: "France", location_code: 2250, country_iso_code: "FR", location_type: "Country",
      available_languages: [{ available_sources: ["google"], language_code: "fr", language_name: "French" }] },
  ]));
  await expect(fetchKeywordCountries()).resolves.toEqual([
    { name: "France", code: 2250, iso: "FR", languages: [{ code: "fr", name: "French" }] },
    { name: "Nigeria", code: 2566, iso: "NG", languages: [{ code: "en", name: "English" }] },
  ]);
});

it("requests the seed and keeps metrics for the same keyword specific to each country's target", async () => {
  provider((url, init) => {
    expect(url).toBe("https://api.dataforseo.com/v3/dataforseo_labs/google/related_keywords/live");
    expect(new Headers(init.headers).get("authorization")).toBe("Basic Zml4dHVyZS11c2VyOmZpeHR1cmUtcGFzcw==");
    const [request] = JSON.parse(String(init.body));
    expect(request).toMatchObject({ keyword: "sleep health", language_code: "en", include_seed_keyword: true });
    const country = request.location_code;
    return envelope([{
      location_code: country, language_code: "en", seed_keyword: "sleep health", items: [],
      seed_keyword_data: { keyword: "sleep health", location_code: country, language_code: "en",
        keyword_info: { search_volume: country === 2566 ? 0 : 700, competition: 0, last_updated_time: "2026-09-15 12:30:00 +00:00", monthly_searches: [{ year: 2026, month: 8 }, { year: 2026, month: 7 }] },
        keyword_properties: { keyword_difficulty: 0 } },
    }]);
  });
  const ng = await fetchRelatedKeywords("sleep health", nigeria);
  const us = await fetchRelatedKeywords("sleep health", usa);
  expect(ng).toEqual([{
    keyword: "sleep health", monthlySearches: 0, organicDifficulty: 0, advertiserCompetition: 0,
    competitionLevel: null, adsUpdatedAt: "2026-09-15T12:30:00.000Z", reportingPeriod: { from: "2026-07", to: "2026-08" },
  }]);
  expect(us[0]?.monthlySearches).toBe(700);
});

it("deduplicates the dedicated seed, retains partial metrics and drops off-target entries", async () => {
  const local = { location_code: 2566, language_code: "en" };
  provider(() => envelope([{
    ...local, seed_keyword: "sleep health",
    seed_keyword_data: [{ ...local, keyword: "Sleep Health", keyword_properties: { keyword_difficulty: 12 } }],
    items: [
      { keyword_data: { ...local, keyword: "sleep   health", keyword_info: { search_volume: 25 } } },
      { keyword_data: { ...local, keyword: "sleep routine", keyword_info: { competition_level: "LOW" } } },
      { keyword_data: { ...local, location_code: 2840, keyword: "other market" } },
      { keyword_data: { ...local, language_code: "fr", keyword: "other language" } },
    ],
  }]));
  const rows = await fetchRelatedKeywords("sleep health", nigeria);
  expect(rows).toMatchObject([
    { keyword: "Sleep Health", monthlySearches: 25, organicDifficulty: 12, advertiserCompetition: null },
    { keyword: "sleep routine", monthlySearches: null, organicDifficulty: null, advertiserCompetition: null, competitionLevel: "LOW" },
  ]);
});

it("reports task-level quota failures without including provider output", async () => {
  provider(() => Response.json({
    status_code: 20000, tasks: [{ status_code: 40202, status_message: "fixture private output" }],
  }));
  await expect(fetchRelatedKeywords("sleep health", nigeria)).rejects.toMatchObject({ status: 429 });
});

it.each([{ result: null }, { result: [] }, { result: [null] }])("rejects an unverified empty task payload (%j)", async ({ result }) => {
  provider(() => envelope(result));
  await expect(fetchRelatedKeywords("sleep health", nigeria)).rejects.toMatchObject({ status: 502 });
});

it("accepts the documented no-results task status", async () => {
  provider(() => Response.json({ status_code: 20000, tasks: [{ status_code: 40102, result: null }] }));
  await expect(fetchRelatedKeywords("sleep health", nigeria)).resolves.toEqual([]);
});

it("accepts a successful, matching result with explicitly empty seed and related data", async () => {
  provider(() => envelope([{
    seed_keyword: "sleep health", location_code: 2566, language_code: "en",
    items_count: 0, total_count: 0, seed_keyword_data: null, items: null,
  }]));
  await expect(fetchRelatedKeywords("sleep health", nigeria)).resolves.toEqual([]);
});
