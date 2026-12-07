import "server-only";
import { z } from "zod";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/** An error that maps directly onto the API's JSON error envelope. */
export class ApiHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Builds `{ error: { code, message, details? } }` with a no-store cache policy. */
export function apiError(status: number, code: string, message: string, details?: unknown): Response {
  return Response.json(
    { error: { code, message, ...(details === undefined ? {} : { details }) } },
    { status, headers: NO_STORE },
  );
}

/** JSON success (or custom) response that never gets cached. */
export function apiJson(value: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "no-store");
  return Response.json(value, { ...init, headers });
}

/** Reads a JSON body and validates it, throwing `ApiHttpError` on any failure. */
export async function readJson<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    throw new ApiHttpError(415, "unsupported_media_type", "Send the request body as JSON.");
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new ApiHttpError(400, "invalid_request", "Check the request body.");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiHttpError(400, "invalid_request", "Check the request body.", parsed.error.issues);
  }
  return parsed.data;
}
