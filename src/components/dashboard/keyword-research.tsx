"use client";

import { useRef, useState } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { MAX_KEYWORD_LENGTH, normalizeKeyword, type KeywordCatalogue, type KeywordCountry, type KeywordReport, type TargetKeyword } from "@/lib/seo/keyword-types";

const endpoint = "/api/seo/keywords";
const localizedNumber = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });
const selectClass = "h-11 w-full rounded-xl border bg-background px-3 text-sm focus-visible:outline-ring";

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data?.error ?? "Keyword research is temporarily unavailable.");
  return data as T;
}

function formatMetric(value: number | null) {
  return value == null ? "—" : localizedNumber.format(value);
}

export function KeywordResearch({ selected, onSelect }: {
  selected: TargetKeyword | null;
  onSelect: (keyword: TargetKeyword | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [catalogue, setCatalogue] = useState<KeywordCatalogue>({ countries: [], notice: null });
  const { countries, notice } = catalogue;
  const [countryCode, setCountryCode] = useState<number>();
  const [languageCode, setLanguageCode] = useState("");
  const [report, setReport] = useState<{ query: string; result: KeywordReport; fromCache: boolean }>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const requestRunning = useRef(false);
  const country = countries.find((item) => item.code === countryCode);

  function chooseCountry(country: KeywordCountry) {
    setCountryCode(country.code);
    setLanguageCode(country.languages.find((language) => language.code === "en")?.code ?? country.languages[0].code);
  }

  async function loadCountries() {
    if (requestRunning.current) return;
    requestRunning.current = true;
    setBusy(true);
    setError("");
    setStatus("Loading supported countries…");
    try {
      const catalogue = await request<KeywordCatalogue>(endpoint);
      const preferred = catalogue.countries.find((item) => (item.iso === "NG" || item.name === "Nigeria")
        && item.languages.some((language) => language.code === "en"));
      const current = catalogue.countries.find((item) => item.code === countryCode);
      setCatalogue(catalogue);
      if (!current?.languages.some((language) => language.code === languageCode)) {
        chooseCountry(current ?? preferred ?? catalogue.countries[0]);
      }
      setStatus("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not load countries.");
      setStatus("");
    } finally {
      requestRunning.current = false;
      setBusy(false);
    }
  }

  async function lookup(live: boolean) {
    const normalized = normalizeKeyword(query);
    if (!normalized || countryCode == null || !languageCode || (live && notice) || requestRunning.current) return;
    requestRunning.current = true;
    setBusy(true);
    setError("");
    setStatus(live ? "Fetching free keyword data…" : "Checking saved keyword data…");
    const payload = { query: normalized, countryCode, languageCode };
    try {
      const result = live
        ? await request<KeywordReport>(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        })
        : await request<KeywordReport | null>(`${endpoint}?${new URLSearchParams({ ...payload, countryCode: String(countryCode) })}`);

      setReport(result ? { query: normalized, result, fromCache: !live } : undefined);
      setStatus(result ? "" : "No saved results for this keyword and market.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Keyword research failed.");
      setStatus("");
    } finally {
      requestRunning.current = false;
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="keyword-research-heading" className="grid gap-3 rounded-2xl border bg-card p-5">
      <h2 id="keyword-research-heading" className="font-semibold">Keyword research</h2>
      {selected && (
        <div className="space-y-1 text-sm">
          <p className="break-words"><strong>Target keyword</strong><br />{selected.keyword}</p>
          <p className="text-muted-foreground">{selected.country} · {selected.language}</p>
          <Button type="button" variant="link" size="sm" onClick={() => onSelect(null)}>Clear target</Button>
        </div>
      )}
      <Dialog open={open} onOpenChange={(next) => {
        setOpen(next);
        if (next && (!countries.length || notice)) void loadCountries();
      }}>
        <DialogTrigger asChild>
          <Button type="button" variant="outline"><Search /> Research keywords</Button>
        </DialogTrigger>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>Keyword research</DialogTitle>
            <DialogDescription>Enter a topic or keyword and choose the country and language you want to reach.</DialogDescription>
          </DialogHeader>
          {country && (
            <form className="grid gap-4" onSubmit={(event) => {
              event.preventDefault();
              void lookup(false);
            }}>
              <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-[1.5fr_1fr_1fr]">
                <Field label="Topic or keyword" htmlFor="keyword-query">
                  <Input id="keyword-query" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={MAX_KEYWORD_LENGTH} required />
                </Field>
                <Field label="Country" htmlFor="keyword-country">
                  <select id="keyword-country" className={selectClass} value={countryCode} onChange={(event) => {
                    const selectedCountry = countries.find((option) => option.code === Number(event.target.value));
                    if (selectedCountry) chooseCountry(selectedCountry);
                  }}>
                    {countries.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
                  </select>
                </Field>
                <Field label="Language" htmlFor="keyword-language">
                  <select id="keyword-language" className={selectClass} value={languageCode} onChange={(event) => setLanguageCode(event.target.value)}>
                    {country.languages.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
                  </select>
                </Field>
              </fieldset>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="outline" disabled={busy || !query.trim()}>Check saved results</Button>
                <Button type="button" disabled={busy || Boolean(notice) || !query.trim()} onClick={() => void lookup(true)}>Fetch live results (free)</Button>
              </div>
            </form>
          )}
          {notice && (
            <div>
              <p className="text-sm text-muted-foreground">{notice}</p>
              <Button type="button" variant="link" size="sm" disabled={busy} onClick={() => void loadCountries()}>Retry live access</Button>
            </div>
          )}
          {error && (
            <div>
              <p role="alert" className="text-sm text-destructive">{error}</p>
              {!country && <Button type="button" variant="link" size="sm" disabled={busy} onClick={() => void loadCountries()}>Retry loading countries</Button>}
            </div>
          )}
          <p role="status" className={status ? "text-sm text-muted-foreground" : "sr-only"}>{status}</p>
          {report && (
            <KeywordResults report={report} onSelect={(keyword) => {
              onSelect(keyword);
              setOpen(false);
            }} />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function KeywordResults({ report, onSelect }: {
  report: { query: string; result: KeywordReport; fromCache: boolean };
  onSelect: (keyword: TargetKeyword) => void;
}) {
  const { target, keywords, fetchedAt, provider, stale } = report.result;
  return (
    <section className="grid min-w-0 gap-2 border-t pt-4" aria-labelledby="keyword-results-heading">
      <h3 id="keyword-results-heading" className="break-words font-semibold">Results for “{report.query}”</h3>
      <p className="text-sm text-muted-foreground">
        {target.country} · {target.language} · {provider} · {report.fromCache ? "Saved" : "Fetched"} {dateFormat.format(new Date(fetchedAt))}
        {stale ? " · Cached over 14 days ago" : ""}
      </p>
      {keywords.length ? (
        <>
          <div className="min-w-0 overflow-x-auto" tabIndex={0} role="region" aria-label="Keyword metrics">
            <Table className="min-w-[42rem]">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Keyword</TableHead>
                  <TableHead scope="col">Monthly searches</TableHead>
                  <TableHead scope="col">Organic difficulty</TableHead>
                  <TableHead scope="col">Ad competition</TableHead>
                  <TableHead scope="col"><span className="sr-only">Select target keyword</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {keywords.map((item) => (
                  <TableRow key={item.keyword}>
                    <TableCell className="max-w-64 break-words font-medium">
                      {item.keyword}
                      {(item.reportingPeriod || item.adsUpdatedAt || item.trendInterest != null || (item.rising?.length ?? 0) > 0) && (
                        <div className="mt-1 text-xs font-normal text-muted-foreground">
                          {item.reportingPeriod && <p>Volume period {item.reportingPeriod.from} to {item.reportingPeriod.to}</p>}
                          {item.adsUpdatedAt && <p>Ads data updated {dateFormat.format(new Date(item.adsUpdatedAt))}</p>}
                          {item.trendInterest != null && <p>Trend interest {item.trendInterest}/100</p>}
                          {(item.rising?.length ?? 0) > 0 && <p>Rising: {item.rising!.join(", ")}</p>}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>{formatMetric(item.monthlySearches)}</TableCell>
                    <TableCell>{formatMetric(item.organicDifficulty)}</TableCell>
                    <TableCell>
                      {formatMetric(item.advertiserCompetition)}
                      {item.competitionLevel && <span className="ml-1 text-xs capitalize text-muted-foreground">{item.competitionLevel.toLowerCase()}</span>}
                    </TableCell>
                    <TableCell>
                      <Button type="button" variant="outline" size="sm" aria-label={`Use keyword ${item.keyword}`} onClick={() => onSelect({ ...target, keyword: item.keyword })}>
                        Use keyword
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <p className="text-xs text-muted-foreground">Ideas from autocomplete + relative Trends interest (0-100). No exact volume. Dash = no data.</p>
        </>
      ) : <p className="text-sm text-muted-foreground">The provider returned no keywords for this market.</p>}
    </section>
  );
}
