import { cacheGet, cacheSet } from "./cache.js";

export interface Idea {
  keyword: string;
  score: number;
}

export class UpstreamBusy extends Error {
  constructor(message = "Suggestions are rate-limited. Try again later.") {
    super(message);
    this.name = "UpstreamBusy";
  }
}

export const IDEAS_TTL_MS = 24 * 60 * 60 * 1000;

const MAX_CONCURRENT = 5;
const STAGGER_MS = 150;
const UPSTREAM_TIMEOUT_MS = 8000;
const MAX_429_RETRIES = 2;

export function normalizeKeyword(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim();
}

export function ideasCacheKey(seed: string, gl: string, hl: string): string {
  return `ideas:${gl}:${hl}:${normalizeKeyword(seed).toLowerCase()}`;
}

export function buildExpansions(seed: string): string[] {
  const letters = Array.from({ length: 26 }, (_, i) =>
    String.fromCharCode(97 + i),
  );
  return [
    seed,
    ...letters.map((c) => `${seed} ${c}`),
    `how ${seed}`,
    `what ${seed}`,
    `why ${seed}`,
    `best ${seed}`,
    `${seed} near me`,
  ];
}

function upstreamUrl(query: string, gl: string, hl: string): string {
  const params = new URLSearchParams({
    client: "firefox",
    q: query,
    hl,
    gl,
  });
  return `https://suggestqueries.google.com/complete/search?${params.toString()}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

interface QueryResult {
  suggestions: string[];
  /** True when the upstream answered with parseable JSON. */
  answered: boolean;
}

async function fetchSuggestions(
  query: string,
  gl: string,
  hl: string,
): Promise<QueryResult> {
  for (let attempt = 0; attempt <= MAX_429_RETRIES; attempt++) {
    if (attempt > 0) await sleep(500 * 2 ** (attempt - 1));
    let res: Response;
    try {
      res = await fetch(upstreamUrl(query, gl, hl), {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch {
      return { suggestions: [], answered: false };
    }
    if (res.status === 429) continue;
    if (!res.ok) return { suggestions: [], answered: false };
    const text = await res.text();
    if (/captcha/i.test(text)) return { suggestions: [], answered: false };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { suggestions: [], answered: false };
    }
    if (!Array.isArray(parsed) || !Array.isArray(parsed[1])) {
      return { suggestions: [], answered: false };
    }
    const suggestions = (parsed[1] as unknown[]).filter(
      (s): s is string => typeof s === "string",
    );
    return { suggestions, answered: true };
  }
  return { suggestions: [], answered: false };
}

export async function fetchIdeas(
  seed: string,
  gl: string,
  hl: string,
  limit: number,
): Promise<Idea[]> {
  const normSeed = normalizeKeyword(seed);
  const key = ideasCacheKey(normSeed, gl, hl);
  const cached = cacheGet<Idea[]>(key);
  if (cached) return cached.slice(0, limit);

  const queries = buildExpansions(normSeed);
  const lists: string[][] = [];
  let answered = 0;
  const pending = new Set<Promise<void>>();
  const run = async (query: string): Promise<void> => {
    const result = await fetchSuggestions(query, gl, hl);
    if (result.answered) {
      answered += 1;
      lists.push(result.suggestions);
    }
  };
  for (let i = 0; i < queries.length; i++) {
    while (pending.size >= MAX_CONCURRENT) await Promise.race(pending);
    const task: Promise<void> = run(queries[i] as string);
    pending.add(task);
    void task.finally(() => {
      pending.delete(task);
    });
    if (i < queries.length - 1) await sleep(STAGGER_MS);
  }
  await Promise.all([...pending]);

  if (answered === 0) throw new UpstreamBusy();

  const freq = new Map<string, { keyword: string; count: number; pos: number }>();
  for (const list of lists) {
    list.forEach((raw, position) => {
      const keyword = normalizeKeyword(raw);
      if (!keyword) return;
      const lookup = keyword.toLowerCase();
      const entry = freq.get(lookup) ?? { keyword, count: 0, pos: 0 };
      entry.count += 1;
      entry.pos += position;
      freq.set(lookup, entry);
    });
  }
  if (freq.size === 0) throw new UpstreamBusy();

  const ideas: Idea[] = [...freq.values()].map((entry) => ({
    keyword: entry.keyword,
    score: entry.count * 10 - entry.pos / entry.count,
  }));
  ideas.sort((a, b) => b.score - a.score);
  cacheSet(key, ideas, IDEAS_TTL_MS);
  return ideas.slice(0, limit);
}
