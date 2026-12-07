/** Every permission an API key can carry. Stored scopes outside this list are ignored. */
export const SCOPES = [
  "calendar:read",
  "calendar:write",
  "posts:read",
  "posts:write",
  "articles:read",
  "articles:write",
  "ideas:read",
  "ideas:write",
  "media:read",
  "media:write",
  "analytics:read",
  "accounts:read",
  "webhooks:manage",
] as const;

export type Scope = (typeof SCOPES)[number];

const LABELS: Record<Scope, string> = {
  "calendar:read": "Read the calendar",
  "calendar:write": "Manage the calendar",
  "posts:read": "Read posts",
  "posts:write": "Create and edit posts",
  "articles:read": "Read articles",
  "articles:write": "Create and edit articles",
  "ideas:read": "Read ideas",
  "ideas:write": "Manage ideas",
  "media:read": "Read media",
  "media:write": "Upload and manage media",
  "analytics:read": "Read analytics",
  "accounts:read": "Read connected accounts",
  "webhooks:manage": "Manage webhooks",
};

export function scopeLabel(scope: Scope): string {
  return LABELS[scope];
}
