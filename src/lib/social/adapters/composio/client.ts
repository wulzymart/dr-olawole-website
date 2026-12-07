import "server-only";
import { getSecret } from "@/lib/secrets";

const DEFAULT_BASE_URL = "https://backend.composio.dev/api/v3.1";
const TIMEOUT_MS = 30_000;

export class ComposioError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ComposioError";
  }
}

function baseUrl(): string {
  return (process.env.COMPOSIO_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

/** Composio puts the useful text in `message`, `error`, or `error.message`. */
function providerMessage(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const nested = record.error && typeof record.error === "object"
    ? (record.error as Record<string, unknown>).message
    : undefined;
  for (const value of [record.message, record.error, nested]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function fallbackMessage(status: number): string {
  if (status === 401 || status === 403) return "Composio rejected the API key. Update it in the studio accounts page.";
  if (status === 429) return "Composio is rate-limited. Try again later.";
  if (status >= 500) return "Composio is temporarily unavailable. Try again later.";
  return `Composio rejected the request (${status}).`;
}

function failure(status: number, body: unknown): ComposioError {
  const retryable = status === 429 || status >= 500;
  return new ComposioError(providerMessage(body) ?? fallbackMessage(status), status, retryable);
}

/** Thin JSON client for the Composio REST API. Never logs or returns the API key. */
export async function composioRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const apiKey = await getSecret("composio_api_key");
  if (!apiKey) {
    throw new ComposioError("Composio is not configured. Add your API key in the studio accounts page.", 503, false);
  }

  const headers = new Headers(init?.headers);
  headers.set("x-api-key", apiKey);
  headers.set("Content-Type", "application/json");

  let response: Response;
  try {
    response = await fetch(`${baseUrl()}${path}`, {
      ...init,
      headers,
      cache: "no-store",
      signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ComposioError("Composio could not be reached. Try again later.", 502, true);
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw failure(response.status, body);
  return body as T;
}
