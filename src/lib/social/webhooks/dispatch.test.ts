import { createHmac } from "node:crypto";
import { expect, it, vi } from "vitest";
import { encrypt } from "@/lib/crypto";
import { querySql } from "@/lib/db/test-query";
import {
  MAX_DELIVERY_ATTEMPTS,
  deliverDue,
  enqueueEvent,
  retryWaitMinutes,
  retryWaitSql,
  type DeliveryFailure,
  type DueDelivery,
} from "./dispatch";

vi.mock("server-only", () => ({}));

// The dispatcher decrypts the stored secret before signing.
process.env.SETTINGS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

const NOW = new Date("2026-12-08T12:00:00.000Z");
const TIMESTAMP = Math.floor(NOW.getTime() / 1000);

function delivery(extra: Partial<DueDelivery> = {}): DueDelivery {
  return {
    id: "d1",
    webhook_id: "w1",
    event: "post.published",
    payload: { postId: "p1" },
    attempts: 0,
    url: "https://hooks.example/studio",
    secret_ciphertext: encrypt("whsec"),
    ...extra,
  };
}

function fakeFetch(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond(String(input), init ?? {});
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
}

it("waits the cumulative backoff before each attempt", () => {
  // Nothing has failed before the first attempt: no wait.
  expect([0, 1, 2, 3, 4].map(retryWaitMinutes)).toEqual([0, 1, 6, 36, 156]);
});

it("renders the cumulative schedule into the due query", () => {
  const query = querySql(retryWaitSql());
  expect(query.sql).toContain(`"social_webhook_deliveries"."attempts"`);
  expect(query.sql).toContain("interval '1 minute'");
  expect(query.params).toEqual(expect.arrayContaining([0, 1, 6, 36, 156]));
});

it("posts the payload with signed headers and marks the delivery delivered", async () => {
  const { calls, fetch } = fakeFetch(() => new Response(null, { status: 200 }));
  const delivered: { status: number; at: string }[] = [];

  const result = await deliverDue(20, {
    due: async () => [delivery()],
    fetch,
    markDelivered: async (_delivery, status, at) => {
      delivered.push({ status, at });
    },
    markRetry: vi.fn(),
    markFailed: vi.fn(),
    now: () => NOW,
  });

  expect(result).toEqual({ delivered: 1, failed: 0, retried: 0 });
  const body = JSON.stringify({ postId: "p1" });
  const headers = calls[0].init.headers as Record<string, string>;
  expect(calls[0].url).toBe("https://hooks.example/studio");
  expect(calls[0].init).toMatchObject({ method: "POST", body });
  expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  expect(headers["X-Studio-Event"]).toBe("post.published");
  expect(headers["X-Studio-Delivery"]).toBe("d1");
  expect(headers["X-Studio-Signature"]).toBe(
    `t=${TIMESTAMP},v1=${createHmac("sha256", "whsec").update(`${TIMESTAMP}.${body}`).digest("hex")}`,
  );
  expect(delivered).toEqual([{ status: 200, at: NOW.toISOString() }]);
});

it("keeps a delivery pending with one more attempt after a 500", async () => {
  const retries: DeliveryFailure[] = [];
  const { fetch } = fakeFetch(() => new Response(null, { status: 500 }));

  const result = await deliverDue(20, {
    due: async () => [delivery({ attempts: 2 })],
    fetch,
    markDelivered: vi.fn(),
    markRetry: async (_delivery, failure) => {
      retries.push(failure);
    },
    markFailed: vi.fn(),
    now: () => NOW,
  });

  expect(result).toEqual({ delivered: 0, failed: 0, retried: 1 });
  expect(retries).toEqual([{ attempts: 3, status: 500, error: "HTTP 500" }]);
});

it("marks the fifth failed attempt as failed instead of retrying again", async () => {
  const { fetch } = fakeFetch(() => new Response(null, { status: 503 }));
  const failed: DeliveryFailure[] = [];
  const retry = vi.fn();

  const result = await deliverDue(20, {
    due: async () => [delivery({ attempts: MAX_DELIVERY_ATTEMPTS - 1 })],
    fetch,
    markDelivered: vi.fn(),
    markRetry: retry,
    markFailed: async (_delivery, failure) => {
      failed.push(failure);
    },
    now: () => NOW,
  });

  expect(result).toEqual({ delivered: 0, failed: 1, retried: 0 });
  expect(retry).not.toHaveBeenCalled();
  expect(failed).toEqual([{ attempts: MAX_DELIVERY_ATTEMPTS, status: 503, error: "HTTP 503" }]);
});

it("retries a network error with its message and no status", async () => {
  const retries: DeliveryFailure[] = [];
  const { fetch } = fakeFetch(() => {
    throw new Error("connection refused");
  });

  const result = await deliverDue(20, {
    due: async () => [delivery()],
    fetch,
    markDelivered: vi.fn(),
    markRetry: async (_delivery, failure) => {
      retries.push(failure);
    },
    markFailed: vi.fn(),
    now: () => NOW,
  });

  expect(result).toEqual({ delivered: 0, failed: 0, retried: 1 });
  expect(retries).toEqual([{ attempts: 1, status: null, error: "connection refused" }]);
});

it("fails one undecryptable delivery and still sends the next", async () => {
  const failed: DeliveryFailure[] = [];
  const delivered: string[] = [];
  const { calls, fetch } = fakeFetch(() => new Response(null, { status: 200 }));

  const result = await deliverDue(20, {
    due: async () => [
      delivery({ id: "bad", secret_ciphertext: "v1.not-a-real.iv.tag" }),
      delivery({ id: "good" }),
    ],
    fetch,
    markDelivered: async (sent) => {
      delivered.push(sent.id);
    },
    markRetry: vi.fn(),
    markFailed: async (_delivery, failure) => {
      failed.push(failure);
    },
    now: () => NOW,
  });

  expect(result).toEqual({ delivered: 1, failed: 1, retried: 0 });
  expect(failed).toEqual([{ attempts: 1, status: null, error: "Could not decrypt the webhook secret." }]);
  expect(delivered).toEqual(["good"]);
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toBe("https://hooks.example/studio");
});

function fakeEnqueueDb(hooks: { id: string }[]) {
  const inserted: Record<string, unknown>[][] = [];
  return {
    inserted,
    db: {
      select: () => ({
        from: () => ({
          where: async () => hooks,
        }),
      }),
      insert: () => ({
        values: async (rows: Record<string, unknown>[]) => {
          inserted.push(rows);
        },
      }),
    },
  };
}

it("queues one delivery per active webhook subscribed to the event", async () => {
  const { inserted, db } = fakeEnqueueDb([{ id: "w1" }, { id: "w2" }]);

  const count = await enqueueEvent("inbox.message", { itemId: "i1" }, db as never);

  expect(count).toBe(2);
  expect(inserted).toEqual([[
    { webhook_id: "w1", event: "inbox.message", payload: { itemId: "i1" } },
    { webhook_id: "w2", event: "inbox.message", payload: { itemId: "i1" } },
  ]]);
});

it("inserts nothing when no webhook subscribes to the event", async () => {
  const { inserted, db } = fakeEnqueueDb([]);

  await expect(enqueueEvent("post.failed", { postId: "p1" }, db as never)).resolves.toBe(0);
  expect(inserted).toEqual([]);
});
