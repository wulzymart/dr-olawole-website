import "server-only";
import { z } from "zod";
import { normalizeKeyword, type KeywordCountry, type KeywordMarket, type KeywordMetrics } from "./keyword-types";

export class KeywordResearchError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function sidecar(): { url: string; token?: string } | null {
  const url = process.env.KEYWORD_SIDECAR_URL?.trim().replace(/\/+$/, "");
  if (!url) return null;
  const token = process.env.KEYWORD_SIDECAR_TOKEN?.trim();
  return { url, token: token ? token : undefined };
}

export function isKeywordResearchConfigured() {
  return sidecar() !== null;
}

/** Sidecar catalogue codes are two-letter `gl` values; pack them into the numeric app code. */
export function packCountryCode(gl: string): number {
  return (gl.charCodeAt(0) << 8) | gl.charCodeAt(1);
}

function unpackCountryCode(code: number): string | null {
  if (!Number.isInteger(code) || code < 0 || code > 0xffff) return null;
  const gl = String.fromCharCode(code >> 8, code & 0xff);
  return /^[A-Z]{2}$/.test(gl) ? gl : null;
}

async function requestSidecar(path: string): Promise<unknown> {
  const config = sidecar();
  if (!config) {
    throw new KeywordResearchError(503, "Configure KEYWORD_SIDECAR_URL in the server environment to fetch keyword data.");
  }

  let response: Response;
  try {
    response = await fetch(`${config.url}${path}`, {
      headers: config.token ? { Authorization: `Bearer ${config.token}` } : {},
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new KeywordResearchError(503, "The free keyword service is temporarily unavailable. Try again later.");
  }

  if (response.status === 429) {
    throw new KeywordResearchError(429, "The free keyword service is rate-limited. Try again later.");
  }
  if (response.status === 503) {
    throw new KeywordResearchError(503, "The free keyword service is temporarily unavailable. Try again later.");
  }
  if (!response.ok) {
    throw new KeywordResearchError(502, "The free keyword service is temporarily unavailable. Try again later.");
  }
  return response.json().catch(() => null);
}

const catalogueSchema = z.object({
  countries: z.array(z.object({
    name: z.string().trim().min(1),
    code: z.string().trim().min(1),
    iso: z.string().trim().min(1).nullish().catch(null),
    languages: z.array(z.object({
      code: z.string().trim().min(1),
      name: z.string().trim().min(1),
    })),
  })),
});

export async function fetchKeywordCountries(): Promise<KeywordCountry[]> {
  const parsed = catalogueSchema.safeParse(await requestSidecar("/catalogue"));
  if (!parsed.success) {
    throw new KeywordResearchError(502, "The free keyword service is temporarily unavailable. Try again later.");
  }
  const countries = parsed.data.countries.flatMap((country) => {
    if (!/^[A-Z]{2}$/.test(country.code)) return [];
    const languages = country.languages
      .map((language) => ({ code: language.code, name: language.name }))
      .sort((a, b) => a.name.localeCompare(b.name, "en"));
    return languages.length ? [{
      name: country.name,
      code: packCountryCode(country.code),
      iso: country.iso ?? undefined,
      languages,
    }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name, "en"));
  if (countries.length === 0) {
    throw new KeywordResearchError(502, "The free keyword service did not return any supported countries.");
  }
  return countries;
}

const ideasSchema = z.object({
  ideas: z.array(z.object({
    keyword: z.string().trim().min(1),
  }).passthrough()).nullish(),
});

const trendsSchema = z.object({
  interest: z.array(z.object({
    keyword: z.string(),
    interest: z.number().int().min(0).max(100).nullish().catch(null),
    rising: z.array(z.string()).nullish().catch(null),
  }).passthrough()).nullish(),
});

function pathWith(path: string, value: Record<string, string>) {
  return `${path}?${new URLSearchParams(value).toString()}`;
}

export async function fetchRelatedKeywords(query: string, target: KeywordMarket): Promise<KeywordMetrics[]> {
  const countries = await fetchKeywordCountries();
  const country = countries.find((item) => item.code === target.countryCode);
  const language = country?.languages.find((item) => item.code === target.languageCode);
  const gl = country ? unpackCountryCode(country.code) : null;
  if (!country || !language || !gl) {
    throw new KeywordResearchError(400, "Choose a supported country and language.");
  }

  const ideas = ideasSchema.safeParse(await requestSidecar(pathWith("/ideas", {
    seed: query, gl, hl: language.code, limit: "30",
  }))).data?.ideas ?? [];

  const keywords = new Map<string, string>();
  for (const idea of ideas) {
    const key = normalizeKeyword(idea.keyword);
    if (key && !keywords.has(key)) keywords.set(key, idea.keyword);
  }
  if (keywords.size === 0) return [];

  const top = [...keywords.values()].slice(0, 8).filter((keyword) => !keyword.includes(","));
  const trends = top.length
    ? trendsSchema.safeParse(await requestSidecar(pathWith("/trends", {
        keywords: top.join(","), geo: gl, hl: language.code,
      }))).data?.interest ?? []
    : [];
  const byKeyword = new Map<string, { interest: number | null; rising: string[] | null }>();
  for (const row of trends) {
    const key = normalizeKeyword(row.keyword);
    if (key && !byKeyword.has(key)) {
      byKeyword.set(key, { interest: row.interest ?? null, rising: row.rising ?? null });
    }
  }

  return [...keywords.entries()].map(([key, keyword]) => {
    const trend = byKeyword.get(key);
    return {
      keyword,
      monthlySearches: null,
      organicDifficulty: null,
      advertiserCompetition: null,
      competitionLevel: null,
      adsUpdatedAt: null,
      reportingPeriod: null,
      trendInterest: trend?.interest ?? null,
      rising: trend?.rising ?? null,
    };
  });
}
