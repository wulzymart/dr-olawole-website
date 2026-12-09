import "server-only";
import { and, arrayContains, asc, eq, lte, sql } from "drizzle-orm";
import { decrypt } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { socialWebhookDeliveries, socialWebhooks } from "@/lib/db/schema";
import type { WebhookEvent } from "./service";
import { signatureHeader } from "./sign";

/** A consumer that hangs must not hold the dispatcher. */
export const DELIVERY_TIMEOUT_MS = 10_000;

/** Minutes to wait after each failed attempt; five attempts is the cap. */
export const RETRY_BACKOFF_MINUTES = [1, 5, 30, 120, 360] as const;
export const MAX_DELIVERY_ATTEMPTS = RETRY_BACKOFF_MINUTES.length;

/** One pending delivery joined with the webhook it belongs to. */
export interface DueDelivery {
  id: string;
  webhook_id: string;
  event: string;
  payload: unknown;
  attempts: number;
  url: string;
  secret_ciphertext: string;
}

/** What a failed attempt records on the delivery and its webhook. */
export interface DeliveryFailure {
  attempts: number;
  /** The HTTP status when the endpoint answered, null for a network error or timeout. */
  status: number | null;
  error: string;
}

export interface DeliveryDeps {
  due(limit: number, now: Date): Promise<DueDelivery[]>;
  fetch: typeof fetch;
  markDelivered(delivery: DueDelivery, status: number, at: string): Promise<unknown>;
  markRetry(delivery: DueDelivery, failure: DeliveryFailure, at: string): Promise<unknown>;
  markFailed(delivery: DueDelivery, failure: DeliveryFailure, at: string): Promise<unknown>;
  now(): Date;
}

export interface DeliveryResult {
  delivered: number;
  failed: number;
  retried: number;
}

/** The pool or an open transaction: both expose the same query builders. */
type DeliveryDb = Pick<ReturnType<typeof getDb>, "select" | "insert">;

/**
 * jsonb stores any JSON value; the column type only names the common object
 * case, so the cast stays here instead of leaking into callers.
 */
function asJsonRecord(payload: unknown): Record<string, unknown> {
  return (payload ?? {}) as Record<string, unknown>;
}

/** Queues one delivery per active webhook subscribed to `event`. Returns how many were queued. */
export async function enqueueEvent(
  event: WebhookEvent,
  payload: unknown,
  db: DeliveryDb = getDb(),
): Promise<number> {
  const hooks = await db.select({ id: socialWebhooks.id })
    .from(socialWebhooks)
    .where(and(eq(socialWebhooks.active, true), arrayContains(socialWebhooks.events, [event])));
  if (hooks.length === 0) return 0;

  await db.insert(socialWebhookDeliveries).values(hooks.map((hook) => ({
    webhook_id: hook.id,
    event,
    payload: asJsonRecord(payload),
  })));
  return hooks.length;
}

/**
 * The wait before the next attempt, as a SQL interval. The table has no
 * next-attempt column, so the wait is measured from `created_at`: a retry can
 * never fire earlier than its backoff, though a very old delivery may fire
 * sooner than one measured from the last attempt.
 */
function retryWaitSql() {
  const branches = RETRY_BACKOFF_MINUTES.map(
    (minutes, attempts) => sql`when ${attempts} then ${minutes} * interval '1 minute'`,
  );
  const last = RETRY_BACKOFF_MINUTES[RETRY_BACKOFF_MINUTES.length - 1];
  return sql`case ${socialWebhookDeliveries.attempts} ${sql.join(branches, sql` `)} else ${last} * interval '1 minute' end`;
}

function dueWhere(now: Date) {
  return and(
    eq(socialWebhookDeliveries.status, "pending"),
    lte(
      sql`${socialWebhookDeliveries.created_at} + ${retryWaitSql()}`,
      sql`${now.toISOString()}::timestamptz`,
    ),
  );
}

/** Pending deliveries whose backoff has elapsed, oldest first. */
async function dueDeliveries(limit: number, now: Date): Promise<DueDelivery[]> {
  return getDb().select({
    id: socialWebhookDeliveries.id,
    webhook_id: socialWebhookDeliveries.webhook_id,
    event: socialWebhookDeliveries.event,
    payload: socialWebhookDeliveries.payload,
    attempts: socialWebhookDeliveries.attempts,
    url: socialWebhooks.url,
    secret_ciphertext: socialWebhooks.secret_ciphertext,
  })
    .from(socialWebhookDeliveries)
    .innerJoin(socialWebhooks, eq(socialWebhookDeliveries.webhook_id, socialWebhooks.id))
    .where(dueWhere(now))
    .orderBy(asc(socialWebhookDeliveries.created_at))
    .limit(limit);
}

function defaultDeps(): DeliveryDeps {
  return {
    due: dueDeliveries,
    fetch: globalThis.fetch,
    markDelivered: async (delivery, status, at) => {
      const db = getDb();
      await db.update(socialWebhookDeliveries)
        .set({ status: "delivered", attempts: delivery.attempts + 1, delivered_at: at, last_error: null })
        .where(eq(socialWebhookDeliveries.id, delivery.id));
      await db.update(socialWebhooks)
        .set({ last_delivery_at: at, last_status: status })
        .where(eq(socialWebhooks.id, delivery.webhook_id));
    },
    markRetry: async (delivery, failure, at) => {
      const db = getDb();
      await db.update(socialWebhookDeliveries)
        .set({ attempts: failure.attempts, last_error: failure.error })
        .where(eq(socialWebhookDeliveries.id, delivery.id));
      await db.update(socialWebhooks)
        .set({ last_delivery_at: at, last_status: failure.status })
        .where(eq(socialWebhooks.id, delivery.webhook_id));
    },
    markFailed: async (delivery, failure, at) => {
      const db = getDb();
      await db.update(socialWebhookDeliveries)
        .set({ status: "failed", attempts: failure.attempts, last_error: failure.error })
        .where(eq(socialWebhookDeliveries.id, delivery.id));
      await db.update(socialWebhooks)
        .set({ last_delivery_at: at, last_status: failure.status })
        .where(eq(socialWebhooks.id, delivery.webhook_id));
    },
    now: () => new Date(),
  };
}

/**
 * Posts every due delivery and records the outcome. Any non-2xx answer, network
 * error or timeout is retried until the fifth attempt, then marked failed.
 */
export async function deliverDue(limit = 20, deps: Partial<DeliveryDeps> = {}): Promise<DeliveryResult> {
  const d: DeliveryDeps = { ...defaultDeps(), ...deps };
  const now = d.now();
  const timestamp = Math.floor(now.getTime() / 1000);
  const result: DeliveryResult = { delivered: 0, failed: 0, retried: 0 };

  for (const delivery of await d.due(limit, now)) {
    const body = JSON.stringify(delivery.payload ?? {});
    const signature = signatureHeader(decrypt(delivery.secret_ciphertext), timestamp, body);
    let status: number | null = null;
    let error: string | null = null;

    try {
      const response = await d.fetch(delivery.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Studio-Event": delivery.event,
          "X-Studio-Delivery": delivery.id,
          "X-Studio-Signature": signature,
        },
        body,
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      });
      status = response.status;
      if (!response.ok) error = `HTTP ${response.status}`;
    } catch (thrown) {
      error = thrown instanceof Error ? thrown.message : String(thrown);
    }

    const at = now.toISOString();
    if (error === null) {
      await d.markDelivered(delivery, status ?? 200, at);
      result.delivered += 1;
      continue;
    }

    const failure: DeliveryFailure = { attempts: delivery.attempts + 1, status, error };
    if (failure.attempts >= MAX_DELIVERY_ATTEMPTS) {
      await d.markFailed(delivery, failure, at);
      result.failed += 1;
    } else {
      await d.markRetry(delivery, failure, at);
      result.retried += 1;
    }
  }

  return result;
}
