import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { keywordResearchCache } from "@/lib/db/schema";
import { fetchKeywordCountries, fetchRelatedKeywords, isKeywordResearchConfigured, KeywordResearchError } from "./dataforseo";
import { KEYWORD_PROVIDER, type KeywordCountry, type KeywordReport } from "./keyword-types";

export type KeywordLookup = { countryCode: number; languageCode: string; query: string };

const day = 24 * 60 * 60 * 1000;
let catalogue: { countries: KeywordCountry[]; expiresAt: number } | undefined;

export async function getKeywordCountries() {
  if (isKeywordResearchConfigured() && catalogue && catalogue.expiresAt > Date.now()) return catalogue.countries;
  const countries = await fetchKeywordCountries();
  if (countries.length === 0) throw new KeywordResearchError(502, "DataForSEO did not return any supported countries.");
  catalogue = { countries, expiresAt: Date.now() + day };
  return countries;
}

function reportFrom(row: typeof keywordResearchCache.$inferSelect): KeywordReport {
  return {
    target: row.target,
    keywords: row.keywords,
    provider: KEYWORD_PROVIDER,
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
  const countries = await getKeywordCountries();
  const country = countries.find((item) => item.code === lookup.countryCode);
  const language = country?.languages.find((item) => item.code === lookup.languageCode);
  if (!country || !language) throw new KeywordResearchError(400, "Choose a supported country and language.");

  return getDb().transaction(async (tx) => {
    // One paid call per cache key can run at a time, including across app instances.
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
