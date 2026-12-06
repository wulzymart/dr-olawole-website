import { cacheGet, cacheSet } from "./cache.js";
import { UpstreamBusy } from "./ideas.js";

export { UpstreamBusy };

export interface TrendInterest {
  keyword: string;
  interest: number | null;
  rising: string[];
}

export const TRENDS_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_TREND_KEYWORDS = 5;

const MAX_CONCURRENT = 5;
const STAGGER_MS = 150;
const UPSTREAM_TIMEOUT_MS = 8000;
const MAX_429_RETRIES = 2;

export function normalizeKeyword(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim();
}

export function trendsCacheKey(
  keywords: string[],
  geo: string,
  hl: string,
): string {
  const norm = keywords
    .map((k) => normalizeKeyword(k).toLowerCase())
    .filter((k) => k.length > 0)
    .slice(0, MAX_TREND_KEYWORDS);
  return `trends:${geo}:${hl}:${norm.join(",")}`;
}

/** geo must be a catalogue country code (or 3-letter ISO) or "" for worldwide. */
export function isValidTrendsGeo(
  geo: string,
  codes: Iterable<string>,
): boolean {
  if (geo === "") return true;
  for (const code of codes) {
    if (code === geo) return true;
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function busy(): UpstreamBusy {
  return new UpstreamBusy("Trends is rate-limited. Try again later.");
}

/** Strip the ")]}',\n" XSSI prefix and parse; throws UpstreamBusy on failure. */
function parseTrendsBody(text: string): unknown {
  if (/captcha/i.test(text)) throw busy();
  const stripped = text.replace(/^\)\]\}',?\n/, "");
  try {
    return JSON.parse(stripped);
  } catch {
    throw busy();
  }
}

async function getWithRetry(url: string): Promise<string> {
  for (let attempt = 0; attempt <= MAX_429_RETRIES; attempt++) {
    if (attempt > 0) await sleep(500 * 2 ** (attempt - 1));
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch {
      throw busy();
    }
    if (res.status === 429) continue;
    if (!res.ok) throw busy();
    return res.text();
  }
  throw busy();
}

interface TrendsWidget {
  id?: string;
  title?: string;
  token?: string;
  request?: unknown;
}

function exploreUrl(keywords: string[], geo: string, hl: string): string {
  const comparisonItem = keywords.map((keyword) => ({
    keyword,
    geo,
    time: "today 12-m",
  }));
  const req = JSON.stringify({ comparisonItem, category: 0, property: "" });
  const params = new URLSearchParams({ hl, tz: "0", req });
  return `https://trends.google.com/trends/api/explore?${params.toString()}`;
}

function widgetUrl(
  base: string,
  widget: TrendsWidget,
  hl: string,
): string | undefined {
  if (!widget.token || widget.request === undefined) return undefined;
  const params = new URLSearchParams({
    hl,
    tz: "0",
    req: JSON.stringify(widget.request),
    token: widget.token,
  });
  return `${base}?${params.toString()}`;
}

function averageInterest(timeline: unknown, index: number): number | null {
  if (!Array.isArray(timeline) || timeline.length === 0) return null;
  let sum = 0;
  let count = 0;
  for (const point of timeline) {
    const values = (point as { value?: unknown }).value;
    if (!Array.isArray(values)) continue;
    const raw = values[index];
    if (typeof raw !== "number" || Number.isNaN(raw)) continue;
    sum += raw;
    count += 1;
  }
  if (count === 0) return null;
  return Math.max(0, Math.min(100, Math.round(sum / count)));
}

function topRising(rankedList: unknown): string[] {
  if (!Array.isArray(rankedList)) return [];
  // rankedList[0] = top queries, rankedList[1] = rising queries.
  const rising = rankedList[1] as { rankedKeyword?: unknown } | undefined;
  const keywords = rising?.rankedKeyword;
  if (!Array.isArray(keywords)) return [];
  const out: string[] = [];
  for (const entry of keywords) {
    const query = (entry as { query?: unknown }).query;
    if (typeof query === "string" && query.trim()) {
      out.push(query);
      if (out.length >= 3) break;
    }
  }
  return out;
}

export async function fetchTrends(
  keywordsRaw: string[],
  geo: string,
  hl: string,
): Promise<TrendInterest[]> {
  const keywords = keywordsRaw
    .map(normalizeKeyword)
    .filter((k) => k.length > 0)
    .slice(0, MAX_TREND_KEYWORDS);
  if (keywords.length === 0) return [];

  const key = trendsCacheKey(keywords, geo, hl);
  const cached = cacheGet<TrendInterest[]>(key);
  if (cached) return cached;

  const exploreText = await getWithRetry(exploreUrl(keywords, geo, hl));
  const explore = parseTrendsBody(exploreText) as { widgets?: TrendsWidget[] };
  const widgets = Array.isArray(explore.widgets) ? explore.widgets : [];

  const multiline = widgets.find(
    (w) => w.id === "TIMESERIES" || w.title === "Interest over time",
  );
  const related = widgets.filter((w) => w.id === "RELATED_QUERIES");
  if (!multiline && related.length === 0) throw busy();

  const jobs: Array<{ label: string; url: string; slot?: number }> = [];
  const multilineUrl = multiline ? widgetUrl(
    "https://trends.google.com/trends/api/widgetdata/multiline",
    multiline,
    hl,
  ) : undefined;
  if (multilineUrl) jobs.push({ label: "multiline", url: multilineUrl });
  let slot = 0;
  for (const widget of related) {
    const url = widgetUrl(
      "https://trends.google.com/trends/api/widgetdata/relatedsearches",
      widget,
      hl,
    );
    if (url) jobs.push({ label: "related", url, slot: slot++ });
  }
  if (jobs.length === 0) throw busy();

  let multilineText: string | undefined;
  const relatedTexts: Array<string | undefined> = new Array(slot);
  const pending = new Set<Promise<void>>();
  let answered = 0;
  const run = async (job: {
    label: string;
    url: string;
    slot?: number;
  }): Promise<void> => {
    let text: string;
    try {
      text = await getWithRetry(job.url);
    } catch {
      return;
    }
    answered += 1;
    if (job.label === "multiline") {
      multilineText ??= text;
    } else if (job.slot !== undefined) {
      relatedTexts[job.slot] ??= text;
    }
  };
  for (let i = 0; i < jobs.length; i++) {
    while (pending.size >= MAX_CONCURRENT) await Promise.race(pending);
    const task: Promise<void> = run(
      jobs[i] as { label: string; url: string; slot?: number },
    );
    pending.add(task);
    void task.finally(() => {
      pending.delete(task);
    });
    if (i < jobs.length - 1) await sleep(STAGGER_MS);
  }
  await Promise.all([...pending]);

  if (answered === 0) throw busy();

  let timeline: unknown[] = [];
  if (multilineText !== undefined) {
    try {
      const parsed = parseTrendsBody(multilineText) as {
        default?: { timelineData?: unknown };
      };
      const data = parsed.default?.timelineData;
      if (Array.isArray(data)) timeline = data;
    } catch {
      // Leave timeline empty; interests resolve to null below.
    }
  }

  // Attribute rising queries: each RELATED_QUERIES widget answers one
  // keyword in request order, so pair them positionally.
  const risingByKeyword = new Map<string, string[]>();
  const risingSets: string[][] = relatedTexts.map((text) => {
    if (text === undefined) return [];
    try {
      const parsed = parseTrendsBody(text) as {
        default?: { rankedList?: unknown };
      };
      return topRising(parsed.default?.rankedList);
    } catch {
      return [];
    }
  });
  keywords.forEach((keyword, i) => {
    risingByKeyword.set(
      keyword,
      risingSets.length === keywords.length
        ? (risingSets[i] as string[])
        : (risingSets[0] ?? []),
    );
  });

  const result: TrendInterest[] = keywords.map((keyword, i) => ({
    keyword,
    interest: averageInterest(timeline, i),
    rising: risingByKeyword.get(keyword) ?? [],
  }));

  if (result.every((r) => r.interest === null && r.rising.length === 0)) {
    throw busy();
  }

  cacheSet(key, result, TRENDS_TTL_MS);
  return result;
}
