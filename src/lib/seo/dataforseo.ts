import "server-only";
import { z } from "zod";
import { normalizeKeyword, type KeywordCountry, type KeywordMarket, type KeywordMetrics } from "./keyword-types";

const api = "https://api.dataforseo.com/v3/dataforseo_labs";
const envelope = z.object({
  status_code: z.number(),
  tasks: z.array(z.object({ status_code: z.number(), result: z.array(z.unknown()).nullish() })).nullish(),
});

export class KeywordResearchError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function credentials() {
  const login = process.env.DATAFORSEO_LOGIN?.trim();
  const password = process.env.DATAFORSEO_PASSWORD?.trim();
  return login && password ? { login, password } : null;
}

export function isKeywordResearchConfigured() {
  return credentials() !== null;
}

function providerFailure(code?: number) {
  if (code === 401 || code === 40100 || code === 40207) {
    return new KeywordResearchError(503, "Check the DataForSEO API credentials and access settings.");
  }
  if ([402, 40200, 40210].includes(code ?? 0)) {
    return new KeywordResearchError(503, "Check your DataForSEO account balance before trying again.");
  }
  if ([429, 40202, 40203, 40205, 40206, 40209].includes(code ?? 0)) {
    return new KeywordResearchError(429, "DataForSEO reached a request or spending limit. Try again later.");
  }
  return new KeywordResearchError(502, "DataForSEO is temporarily unavailable. Try again later.");
}

async function requestLabs(path: string, task?: object) {
  const auth = credentials();
  if (!auth) throw new KeywordResearchError(503, "Configure DataForSEO in the server environment to fetch keyword data.");

  const response = await fetch(`${api}/${path}`, {
    method: task ? "POST" : "GET",
    headers: {
      Authorization: `Basic ${Buffer.from(`${auth.login}:${auth.password}`).toString("base64")}`,
      ...(task ? { "Content-Type": "application/json" } : {}),
    },
    body: task ? JSON.stringify([task]) : undefined,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  }).catch(() => { throw providerFailure(); });

  const parsed = envelope.safeParse(await response.json().catch(() => null));
  if (!response.ok) throw providerFailure(response.status);
  if (!parsed.success) throw providerFailure();
  if (task && parsed.data.status_code === 40102 && !parsed.data.tasks?.length) {
    return { status_code: 40102, result: null };
  }
  if (parsed.data.status_code !== 20000) throw providerFailure(parsed.data.status_code);

  const [result, unexpectedTask] = parsed.data.tasks ?? [];
  if (!result || unexpectedTask) throw providerFailure();
  return result;
}

const countrySchema = z.object({
  location_code: z.number().int().positive(),
  location_name: z.string().trim().min(1),
  country_iso_code: z.string().regex(/^[A-Z]{2}$/),
  location_type: z.literal("Country"),
  available_languages: z.array(z.unknown()),
});

const languageSchema = z.object({
  available_sources: z.array(z.string()),
  language_code: z.string().trim().min(1),
  language_name: z.string().trim().min(1),
});

export async function fetchKeywordCountries(): Promise<KeywordCountry[]> {
  const { status_code, result } = await requestLabs("locations_and_languages");
  if (status_code !== 20000 || !result?.length) throw providerFailure(status_code);
  return result.flatMap((row) => {
    const country = countrySchema.safeParse(row);
    if (!country.success) return [];
    const languages = country.data.available_languages.flatMap((languageRow) => {
      const language = languageSchema.safeParse(languageRow);
      if (!language.success || !language.data.available_sources.includes("google")) return [];
      return [{ code: language.data.language_code, name: language.data.language_name }];
    }).sort((a, b) => a.name.localeCompare(b.name, "en"));
    return languages.length ? [{
      name: country.data.location_name,
      code: country.data.location_code,
      iso: country.data.country_iso_code,
      languages,
    }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name, "en"));
}

const monthlySearch = z.object({
  year: z.number().int().min(1900).max(9999),
  month: z.number().int().min(1).max(12),
});

const keywordData = z.object({
  keyword: z.string().trim().min(1),
  location_code: z.number().int(),
  language_code: z.string(),
  keyword_info: z.object({
    search_volume: z.number().int().nonnegative().nullish().catch(null),
    competition: z.number().min(0).max(1).nullish().catch(null),
    competition_level: z.enum(["LOW", "MEDIUM", "HIGH"]).nullish().catch(null),
    last_updated_time: z.string().nullish().catch(null),
    monthly_searches: z.array(z.unknown()).nullish().catch(null),
  }).nullish().catch(null),
  keyword_properties: z.object({
    keyword_difficulty: z.number().int().min(0).max(100).nullish().catch(null),
  }).nullish().catch(null),
});

const relatedResult = z.object({
  seed_keyword: z.string(),
  location_code: z.number().int(),
  language_code: z.string(),
  total_count: z.number().int().nonnegative().optional(),
  items_count: z.number().int().nonnegative().optional(),
  items: z.array(z.unknown()).nullish(),
  seed_keyword_data: z.unknown(),
});

const relatedItem = z.object({ keyword_data: z.unknown() });

function reportingPeriod(months: unknown[]) {
  const dates = months.flatMap((row) => {
    const date = monthlySearch.safeParse(row);
    return date.success ? [`${date.data.year}-${String(date.data.month).padStart(2, "0")}`] : [];
  }).sort();
  return dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null;
}

function updatedAt(value: string | null | undefined) {
  const date = value && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}$/.test(value)
    ? new Date(value.replace(" ", "T").replace(" ", ""))
    : null;
  return date && Number.isFinite(date.valueOf()) ? date.toISOString() : null;
}

export async function fetchRelatedKeywords(query: string, target: KeywordMarket): Promise<KeywordMetrics[]> {
  const { status_code, result } = await requestLabs("google/related_keywords/live", {
    keyword: query,
    location_code: target.countryCode,
    language_code: target.languageCode,
    include_seed_keyword: true,
    depth: 1,
    limit: 8,
  });

  if (status_code === 40102 && !result?.length) return [];
  if (![20000, 40106].includes(status_code) || result?.length !== 1) throw providerFailure(status_code);

  const match = relatedResult.safeParse(result[0]);
  if (!match.success || match.data.location_code !== target.countryCode || match.data.language_code !== target.languageCode
    || normalizeKeyword(match.data.seed_keyword) !== query) throw providerFailure();

  const data = match.data;
  const seed = Array.isArray(data.seed_keyword_data) ? data.seed_keyword_data : [data.seed_keyword_data];
  const keywords = new Map<string, KeywordMetrics>();
  for (const item of [...seed, ...(data.items ?? []).map((item) => relatedItem.safeParse(item).data?.keyword_data)]) {
    const parsedKeyword = keywordData.safeParse(item);
    if (!parsedKeyword.success) continue;
    const keyword = parsedKeyword.data;
    if (keyword.location_code !== target.countryCode || keyword.language_code !== target.languageCode) continue;

    const key = normalizeKeyword(keyword.keyword);
    const existing = keywords.get(key);
    const info = keyword.keyword_info;
    keywords.set(key, {
      keyword: existing?.keyword ?? keyword.keyword,
      monthlySearches: existing?.monthlySearches ?? info?.search_volume ?? null,
      organicDifficulty: existing?.organicDifficulty ?? keyword.keyword_properties?.keyword_difficulty ?? null,
      advertiserCompetition: existing?.advertiserCompetition ?? info?.competition ?? null,
      competitionLevel: existing?.competitionLevel ?? info?.competition_level ?? null,
      adsUpdatedAt: existing?.adsUpdatedAt ?? updatedAt(info?.last_updated_time),
      reportingPeriod: existing?.reportingPeriod ?? reportingPeriod(info?.monthly_searches ?? []),
    });
  }

  const explicitlyEmpty = status_code === 20000 && data.total_count === 0 && data.items_count === 0
    && (data.items === null || data.items?.length === 0)
    && (data.seed_keyword_data === null || (Array.isArray(data.seed_keyword_data) && seed.length === 0));
  if (!keywords.size && !explicitlyEmpty) throw providerFailure();

  return [...keywords.values()];
}
