import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { keywordResearchCache } from "@/lib/db/schema";
import { fetchKeywordCountries, fetchRelatedKeywords, isKeywordResearchConfigured, KeywordResearchError } from "./free-provider";
import { KEYWORD_PROVIDER, type KeywordCatalogue, type KeywordCountry, type KeywordReport } from "./keyword-types";

export type KeywordLookup = { countryCode: number; languageCode: string; query: string };

const day = 24 * 60 * 60 * 1000;
let catalogue: { countries: KeywordCountry[]; expiresAt: number } | undefined;

async function getCurrentCountries() {
  if (isKeywordResearchConfigured() && catalogue && catalogue.expiresAt > Date.now()) return catalogue.countries;
  const countries = await fetchKeywordCountries();
  if (countries.length === 0) throw new KeywordResearchError(502, "The free keyword service did not return any supported countries.");
  catalogue = { countries, expiresAt: Date.now() + day };
  return countries;
}

export async function getKeywordCatalogue(): Promise<KeywordCatalogue> {
  try {
    return { countries: await getCurrentCountries(), notice: null };
  } catch (error) {
    if (!(error instanceof KeywordResearchError)) throw error;

    const table = keywordResearchCache;
    const rows = await getDb().selectDistinctOn([table.countryCode, table.languageCode], { target: table.target })
      .from(table).orderBy(table.countryCode, table.languageCode, desc(table.fetchedAt));
    if (!rows.length) throw error;

    const countries = new Map<number, KeywordCountry>();
    for (const { target } of rows) {
      const country = countries.get(target.countryCode) ?? {
        code: target.countryCode, name: target.country, languages: [],
      };
      country.languages.push({ code: target.languageCode, name: target.language });
      countries.set(country.code, country);
    }

    return {
      countries: [...countries.values()]
        .sort((a, b) => a.name.localeCompare(b.name, "en"))
        .map((country) => ({ ...country, languages: country.languages.sort((a, b) => a.name.localeCompare(b.name, "en")) })),
      notice: "Live research is unavailable. You can still check saved results for these markets.",
    };
  }
}

function reportFrom(row: typeof keywordResearchCache.$inferSelect): KeywordReport {
  // The cache has no provider column, so infer it from stored content: legacy
  // DataForSEO rows carry paid metrics (volume/difficulty) that FreeSuggest never writes.
  const legacy = row.keywords.some(
    (keyword) => keyword.monthlySearches != null || keyword.organicDifficulty != null,
  );
  return {
    target: row.target,
    keywords: row.keywords,
    provider: legacy ? "DataForSEO" : KEYWORD_PROVIDER,
    fetchedAt: row.fetchedAt,
    stale: Date.now() - Date.parse(row.fetchedAt) >= 14 * day,
  };
}

export async function readKeywordReport(lookup: KeywordLookup) {
  const [row] = await getDb().select().from(keywordResearchCache).where(and(
    eq(keywordResearchCache.countryCode, lookup.countryCode),
    eq(keywordResearchCache.languageCode, lookup.languageCode),
    eq(keywordResearchCache.query, lookup.query),
  ));
  return row ? reportFrom(row) : null;
}

export async function refreshKeywordReport(lookup: KeywordLookup) {
  const countries = await getCurrentCountries();
  const country = countries.find((item) => item.code === lookup.countryCode);
  const language = country?.languages.find((item) => item.code === lookup.languageCode);
  if (!country || !language) throw new KeywordResearchError(400, "Choose a supported country and language.");

  return getDb().transaction(async (tx) => {
    // One live call per cache key can run at a time, including across app instances.
    const key = JSON.stringify(["keyword_research", lookup.countryCode, lookup.languageCode, lookup.query]);
    const { rows: [lock] } = await tx.execute<{ acquired: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) as acquired`,
    );
    if (!lock?.acquired) throw new KeywordResearchError(409, "This lookup is already running. Check saved results shortly.");

    const target = {
      country: country.name, countryCode: country.code,
      language: language.name, languageCode: language.code,
    };
    const keywords = await fetchRelatedKeywords(lookup.query, target);
    const [row] = await tx.insert(keywordResearchCache).values({ ...lookup, target, keywords, fetchedAt: sql`clock_timestamp()` })
      .onConflictDoUpdate({
        target: [keywordResearchCache.countryCode, keywordResearchCache.languageCode, keywordResearchCache.query],
        set: { target, keywords, fetchedAt: sql`clock_timestamp()` },
      }).returning();
    return reportFrom(row);
  });
}
