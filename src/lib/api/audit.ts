import "server-only";
import { getDb } from "@/lib/db";
import { auditEvents } from "@/lib/db/schema";

/**
 * A write worth recording. `detail` is stored as jsonb and capped at 4,000
 * characters. Never put an API key, token, password or other secret in
 * `detail`: audit rows outlive the request and are shown in the dashboard.
 */
export type AuditEvent = {
  actor: string;
  action: string;
  resource: string;
  resourceId?: string | null;
  detail?: Record<string, unknown>;
  ip?: string | null;
};

const MAX_DETAIL_CHARS = 4_000;

/** The slice of the database client that `audit` needs. */
type AuditSink = {
  insert: (table: typeof auditEvents) => {
    values: (row: Record<string, unknown>) => Promise<unknown>;
  };
};

/**
 * Keeps `detail` valid jsonb while bounding its size: an oversized payload is
 * replaced by its truncated JSON serialization under `truncated`.
 */
function boundedDetail(detail: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!detail) return {};
  const serialized = JSON.stringify(detail);
  return serialized.length <= MAX_DETAIL_CHARS ? detail : { truncated: serialized.slice(0, MAX_DETAIL_CHARS) };
}

/** Inserts one audit row; `db` is injectable so tests can avoid a real database. */
export async function audit(event: AuditEvent, db: unknown = getDb()): Promise<void> {
  await (db as AuditSink).insert(auditEvents).values({
    actor: event.actor,
    action: event.action,
    resource: event.resource,
    resource_id: event.resourceId ?? null,
    detail: boundedDetail(event.detail),
    ip: event.ip ?? null,
  });
}
