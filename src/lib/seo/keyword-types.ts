export const MAX_KEYWORD_LENGTH = 80;
export const KEYWORD_PROVIDER = "FreeSuggest" as const;

export type KeywordLanguage = { code: string; name: string };

export type KeywordCountry = {
  name: string;
  code: number;
  iso?: string;
  languages: KeywordLanguage[];
};

export type KeywordCatalogue = {
  countries: KeywordCountry[];
  notice: string | null;
};

export type KeywordMarket = {
  country: string;
  countryCode: number;
  language: string;
  languageCode: string;
};

export type TargetKeyword = KeywordMarket & { keyword: string };

export type KeywordMetrics = {
  keyword: string;
  monthlySearches: number | null;
  organicDifficulty: number | null;
  advertiserCompetition: number | null;
  competitionLevel: "LOW" | "MEDIUM" | "HIGH" | null;
  adsUpdatedAt: string | null;
  reportingPeriod: { from: string; to: string } | null;
  trendInterest?: number | null;
  rising?: string[] | null;
};

export type KeywordReport = {
  target: KeywordMarket;
  keywords: KeywordMetrics[];
  provider: typeof KEYWORD_PROVIDER | "DataForSEO";
  fetchedAt: string;
  stale: boolean;
};

export function normalizeKeyword(value: string) {
  return value.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
}
