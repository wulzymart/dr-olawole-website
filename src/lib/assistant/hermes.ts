import "server-only";
import { getSecret } from "@/lib/secrets";

const DEFAULT_GATEWAY_URL = "http://127.0.0.1:8642";
const DEFAULT_MODEL = "hermes-agent";
const REQUEST_TIMEOUT_MS = 15_000;
const HEALTH_TIMEOUT_MS = 3_000;

const MISSING_KEY = "The Hermes gateway key is not configured. Set HERMES_API_KEY or add it on the Developer page.";
const UNREACHABLE = "The Hermes gateway could not be reached. Check that the gateway API is running.";
const INVALID_RESPONSE = "The Hermes gateway returned an unexpected response. Check the gateway version and URL.";

/** A gateway failure with the HTTP status the studio should surface. */
export class HermesError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "HermesError";
  }
}

function gatewayUrl(): string {
  return (process.env.HERMES_GATEWAY_URL?.trim() || DEFAULT_GATEWAY_URL).replace(/\/+$/, "");
}

function gatewayModel(): string {
  return process.env.HERMES_MODEL?.trim() || DEFAULT_MODEL;
}

/** Compose supplies the same key to both services. Standalone installs can save one. */
async function hermesKey(): Promise<string | null> {
  return process.env.HERMES_API_KEY?.trim() || await getSecret("hermes_api_key");
}

/** Gateway URL, key and model. The key only ever lives on the server. */
export async function hermesConfig(): Promise<{ url: string; key: string; model: string }> {
  const key = await hermesKey();
  if (!key) throw new HermesError(MISSING_KEY, 503);
  return { url: gatewayUrl(), key, model: gatewayModel() };
}

function failure(status: number): HermesError {
  if (status === 401 || status === 403) {
    return new HermesError("The Hermes gateway rejected the API key. Check HERMES_API_KEY or the saved Developer page key.", 401);
  }
  if (status === 404) {
    return new HermesError("The Hermes gateway could not find that resource.", 404);
  }
  if (status >= 500) {
    return new HermesError("The Hermes gateway is temporarily unavailable. Try again later.", 502);
  }
  return new HermesError(`The Hermes gateway rejected the request (${status}).`, status);
}

/** JSON request to the gateway. Never logs or returns the API key. */
export async function hermesRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const { url, key } = await hermesConfig();
  const headers = new Headers(init?.headers);
  headers.set("authorization", `Bearer ${key}`);
  headers.set("content-type", "application/json");

  let response: Response;
  try {
    response = await fetch(`${url}${path}`, {
      ...init,
      headers,
      cache: "no-store",
      signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new HermesError(UNREACHABLE, 502);
  }

  if (!response.ok) throw failure(response.status);
  if (response.status === 204) return undefined as T;
  const body: unknown = await response.json().catch(() => null);
  return body as T;
}

/** The configured gateway URL and model, without reading the API key. */
export function hermesEndpoint(): { url: string; model: string } {
  return { url: gatewayUrl(), model: gatewayModel() };
}

/** Probes the gateway without throwing: ok, unreachable or unauthorized. */
export async function hermesHealth(): Promise<"ok" | "unreachable" | "unauthorized"> {
  const key = await hermesKey();
  if (!key) return "unauthorized";
  try {
    const response = await fetch(`${gatewayUrl()}/v1/models`, {
      headers: { authorization: `Bearer ${key}` },
      cache: "no-store",
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if (response.ok) {
      const body = await response.json() as { data?: { id?: unknown }[] } | null;
      return Array.isArray(body?.data) && body.data.some((model) => typeof model?.id === "string" && model.id.trim())
        ? "ok" : "unreachable";
    }
    return response.status === 401 || response.status === 403 ? "unauthorized" : "unreachable";
  } catch {
    return "unreachable";
  }
}

type SessionResponse = { session?: { id?: unknown }; id?: unknown } | null;

export async function createHermesSession(title: string, requestedId?: string): Promise<{ id: string }> {
  let body: SessionResponse;
  try {
    const suffix = requestedId ? ` (${requestedId})` : "";
    const sessionTitle = requestedId ? `${title.slice(0, 100 - suffix.length).trimEnd()}${suffix}` : title;
    body = await hermesRequest<SessionResponse>("/api/sessions", {
      method: "POST",
      // Hermes session titles are unique. Keep the website title independent.
      body: JSON.stringify(requestedId ? { id: requestedId, title: sessionTitle } : { title: sessionTitle }),
    });
  } catch (error) {
    if (!requestedId || !(error instanceof HermesError) || error.status !== 409) throw error;
    body = await hermesRequest<SessionResponse>(`/api/sessions/${encodeURIComponent(requestedId)}`);
  }
  const id = body?.session?.id ?? body?.id;
  if (typeof id !== "string" || !id.trim() || (requestedId && id !== requestedId)) {
    throw new HermesError(INVALID_RESPONSE, 502);
  }
  return { id };
}

export async function startRun(input: {
  input: string;
  sessionId: string;
  instructions: string;
  idempotencyKey?: string;
}): Promise<{ runId: string }> {
  const headers = new Headers();
  if (input.idempotencyKey) headers.set("idempotency-key", input.idempotencyKey);
  const run = await hermesRequest<{ run_id: string }>("/v1/runs", {
    method: "POST",
    headers,
    body: JSON.stringify({ input: input.input, session_id: input.sessionId, instructions: input.instructions }),
  });
  if (typeof run?.run_id !== "string" || !run.run_id.trim()) throw new HermesError(INVALID_RESPONSE, 502);
  return { runId: run.run_id };
}

/** Opens the run's SSE stream. The caller owns reading and cancelling the body. */
export async function runEvents(runId: string, signal?: AbortSignal): Promise<Response> {
  const { url, key } = await hermesConfig();
  let response: Response;
  try {
    response = await fetch(`${url}/v1/runs/${encodeURIComponent(runId)}/events`, {
      headers: { authorization: `Bearer ${key}`, accept: "text/event-stream" },
      cache: "no-store",
      signal,
    });
  } catch {
    throw new HermesError(UNREACHABLE, 502);
  }
  if (!response.ok) throw failure(response.status);
  if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "text/event-stream" || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new HermesError(INVALID_RESPONSE, 502);
  }
  return response;
}

export async function stopRun(runId: string): Promise<void> {
  await hermesRequest<void>(`/v1/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" });
}

export async function approveRun(
  runId: string,
  decision: { requestId: string; executionGeneration?: number; choice: "once" | "deny" },
): Promise<void> {
  await hermesRequest<void>(`/v1/runs/${encodeURIComponent(runId)}/approval`, {
    method: "POST",
    body: JSON.stringify({
      request_id: decision.requestId,
      execution_generation: decision.executionGeneration,
      choice: decision.choice,
    }),
  });
}
