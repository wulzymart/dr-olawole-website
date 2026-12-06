import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
