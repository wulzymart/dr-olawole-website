import type { Scope } from "./scopes";

/** The HTTP methods the REST API exposes. */
export type ApiMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * One REST endpoint. `path` is relative to the `/api/v1` server URL and uses
 * OpenAPI's `{id}` placeholders; `scope` is the API-key scope it requires, or
 * `null` when the endpoint is public.
 */
export interface ApiEndpoint {
  method: ApiMethod;
  path: string;
  scope: Scope | null;
  summary: string;
}

/**
 * Every endpoint the REST API serves, in documentation order. The OpenAPI
 * document is generated from this list, and a test asserts the two match, so
 * a new route cannot ship undocumented.
 */
export const API_ENDPOINTS: ApiEndpoint[] = [
  { method: "GET", path: "/accounts", scope: "accounts:read", summary: "List the connected social accounts." },
  { method: "GET", path: "/calendar", scope: "calendar:read", summary: "List the posts scheduled in a date range, grouped by day." },
  { method: "GET", path: "/slots", scope: "calendar:read", summary: "List the queue slots." },
  { method: "PUT", path: "/slots", scope: "calendar:write", summary: "Replace the queue slots." },
  { method: "GET", path: "/posts", scope: "posts:read", summary: "List posts." },
  { method: "POST", path: "/posts", scope: "posts:write", summary: "Create a post." },
  { method: "GET", path: "/posts/{id}", scope: "posts:read", summary: "Read one post with its targets and media." },
  { method: "PATCH", path: "/posts/{id}", scope: "posts:write", summary: "Edit a post." },
  { method: "DELETE", path: "/posts/{id}", scope: "posts:write", summary: "Cancel a post's queued targets." },
  { method: "POST", path: "/posts/{id}/publish", scope: "posts:write", summary: "Publish a post's pending targets now." },
  { method: "POST", path: "/posts/{id}/cancel", scope: "posts:write", summary: "Cancel a post's queued targets." },
  { method: "GET", path: "/articles", scope: "articles:read", summary: "List articles." },
  { method: "POST", path: "/articles", scope: "articles:write", summary: "Create an article." },
  { method: "GET", path: "/articles/{id}", scope: "articles:read", summary: "Read one article." },
  { method: "PATCH", path: "/articles/{id}", scope: "articles:write", summary: "Edit an article." },
  { method: "DELETE", path: "/articles/{id}", scope: "articles:write", summary: "Delete an article." },
  { method: "POST", path: "/articles/{id}/publish", scope: "articles:write", summary: "Publish an article." },
  { method: "GET", path: "/ideas", scope: "ideas:read", summary: "List the idea backlog." },
  { method: "POST", path: "/ideas", scope: "ideas:write", summary: "Capture an idea." },
  { method: "GET", path: "/media", scope: "media:read", summary: "List uploaded media." },
  { method: "POST", path: "/media", scope: "media:write", summary: "Upload a media file." },
  { method: "POST", path: "/media/import", scope: "media:write", summary: "Import media from a public URL." },
  { method: "GET", path: "/webhooks", scope: "webhooks:manage", summary: "List webhooks." },
  { method: "POST", path: "/webhooks", scope: "webhooks:manage", summary: "Create a webhook and return its signing secret once." },
  { method: "DELETE", path: "/webhooks/{id}", scope: "webhooks:manage", summary: "Delete a webhook and its deliveries." },
  { method: "GET", path: "/openapi.json", scope: null, summary: "This OpenAPI document." },
];
