import "server-only";
import { headers } from "next/headers";
import type { NextRequest } from "next/server";
import { currencyForCountry } from "./money";
import type { Currency } from "./types";

/** Edge-provided country, uppercased. Empty when no edge header is present. */
function countryFromEdge(get: (name: string) => string | null): string {
  return (
    get("x-vercel-ip-country") || // Vercel
    get("cf-ipcountry") || // Cloudflare, if ever placed in front
    get("x-country-code") ||
    ""
  ).toUpperCase();
}

/** First client IP from forwarding headers. Empty when the request carries none. */
function clientIpFrom(get: (name: string) => string | null): string {
  const forwarded = get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return (get("x-real-ip") ?? "").trim();
}

/**
 * Best-effort visitor country, two-letter uppercase code or "".
 *
 * Order: edge headers → GEO_DEFAULT_COUNTRY (local development) → a
 * server-side IP lookup → "". Anything unresolved or failed returns "",
 * so callers fall back to the NGN default. Per-request only: no cache.
 */
export async function resolveVisitorCountry(headers: Headers): Promise<string> {
  const get = (name: string) => headers.get(name);
  const edge = countryFromEdge(get);
  if (edge) return edge;

  const override = (process.env.GEO_DEFAULT_COUNTRY ?? "").trim().toUpperCase();
  if (override) return override;

  const ip = clientIpFrom(get);
  const template = process.env.GEOIP_LOOKUP_URL;
  if (!ip || !template) return "";

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(template.replace("{ip}", ip), { signal: controller.signal });
    if (!res.ok) return "";
    const code = (await res.text()).trim().toUpperCase();
    return /^[A-Z]{2}$/.test(code) ? code : "";
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

/** Visitor country from edge headers, inside a Server Component or action. */
export async function getVisitorCountry(): Promise<string> {
  return resolveVisitorCountry(await headers());
}

export async function getVisitorCurrency(): Promise<Currency> {
  return currencyForCountry(await getVisitorCountry());
}

export async function currencyFromRequest(req: NextRequest | Request): Promise<Currency> {
  return currencyForCountry(await resolveVisitorCountry(req.headers));
}
