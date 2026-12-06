import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchIdeas, UpstreamBusy } from "./ideas.js";
import {
  fetchTrends,
  isValidTrendsGeo,
  MAX_TREND_KEYWORDS,
  normalizeKeyword as normalizeTrendKeyword,
} from "./trends.js";

export interface KeywordLanguage {
  code: string;
  name: string;
}

export interface KeywordCountry {
  name: string;
  code: string;
  iso?: string;
  languages: KeywordLanguage[];
}

function loadCatalogue(): KeywordCountry[] {
  const candidates = [
    new URL("./catalogue.json", import.meta.url),
    new URL("../src/catalogue.json", import.meta.url),
  ];
  for (const candidate of candidates) {
    try {
      const raw = fs.readFileSync(candidate, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error("catalogue is not an array");
      return parsed as KeywordCountry[];
    } catch {
      // Try the next candidate location.
    }
  }
  throw new Error("catalogue.json not found next to index.js or in src/");
}

export const CATALOGUE: KeywordCountry[] = loadCatalogue();

function configuredToken(): string {
  return process.env.KEYWORD_SIDECAR_TOKEN ?? process.env.TOKEN ?? "";
}

export function requireToken(
  req: http.IncomingMessage,
  token: string = configuredToken(),
): boolean {
  if (!token) return true;
  return (req.headers.authorization ?? "") === `Bearer ${token}`;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function validGlHl(gl: string, hl: string): boolean {
  const country = CATALOGUE.find((c) => c.code === gl);
  return country?.languages.some((l) => l.code === hl) ?? false;
}

export const MAX_SEED_LENGTH = 80;

export function normalizeSeed(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim();
}

function validSeed(seed: string): boolean {
  if (seed.length === 0 || seed.length > MAX_SEED_LENGTH) return false;
  return !/\p{Cc}/u.test(seed);
}

export function start(port: number, opts: { token?: string; cacheDir: string }): void {
  fs.mkdirSync(opts.cacheDir, { recursive: true });
  const token = opts.token ?? configuredToken();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") {
      json(res, 200, { ok: true });
      return;
    }
    if (token && !requireToken(req, token)) {
      json(res, 401, { error: "Unauthorized" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/catalogue") {
      json(res, 200, { countries: CATALOGUE });
      return;
    }
    if (req.method === "GET" && url.pathname === "/ideas") {
      const seed = normalizeSeed(url.searchParams.get("seed") ?? "");
      const gl = url.searchParams.get("gl") ?? "";
      const hl = url.searchParams.get("hl") ?? "";
      const limit = Math.min(
        Math.max(Number(url.searchParams.get("limit") ?? "30") || 30, 1),
        100,
      );
      if (!validSeed(seed) || !validGlHl(gl, hl)) {
        json(res, 400, { error: "Invalid seed, gl, or hl" });
        return;
      }
      void (async () => {
        try {
          const ideas = await fetchIdeas(seed, gl, hl, limit);
          json(res, 200, { seed, gl, hl, ideas });
        } catch (err) {
          if (err instanceof UpstreamBusy) {
            json(res, 503, { error: err.message });
          } else {
            json(res, 500, { error: "Ideas lookup failed" });
          }
        }
      })().catch(() => {
        // Client went away mid-request; nothing left to write.
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/trends") {
      const keywords = (url.searchParams.get("keywords") ?? "")
        .split(",")
        .map((k) => normalizeTrendKeyword(k))
        .filter((k) => k.length > 0)
        .slice(0, MAX_TREND_KEYWORDS);
      const geo = url.searchParams.get("geo") ?? "";
      const hl = url.searchParams.get("hl") ?? "en";
      const codes = new Set<string>();
      for (const country of CATALOGUE) {
        codes.add(country.code);
        if (country.iso) codes.add(country.iso);
      }
      if (
        keywords.length === 0 ||
        keywords.some((k) => k.length > MAX_SEED_LENGTH || /\p{Cc}/u.test(k)) ||
        !isValidTrendsGeo(geo, codes)
      ) {
        json(res, 400, { error: "Invalid keywords or geo" });
        return;
      }
      void (async () => {
        try {
          const interest = await fetchTrends(keywords, geo, hl);
          json(res, 200, { geo, interest });
        } catch (err) {
          if (err instanceof UpstreamBusy) {
            json(res, 503, { error: err.message });
          } else {
            json(res, 500, { error: "Trends lookup failed" });
          }
        }
      })().catch(() => {
        // Client went away mid-request; nothing left to write.
      });
      return;
    }
    json(res, 404, { error: "Not found" });
  });
  server.listen(port, "0.0.0.0");
}

const invokedAsMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedAsMain) {
  const port = Number(process.env.PORT ?? "8000");
  const cacheDir = process.env.CACHE_DIR ?? "/data";
  start(port, { token: configuredToken() || undefined, cacheDir });
}
