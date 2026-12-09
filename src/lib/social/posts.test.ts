import { beforeEach, expect, it, vi } from "vitest";
import { getTableName, type Table } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { stubRows, stubUpdate } from "@/lib/db/test-query";
import { postInput, postPatchInput } from "./inputs";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

import {
  cancelPost,
  createPost,
  deletePost,
  enqueueTargets,
  publishPost,
  recomputePostStatus,
  rescheduleTarget,
  StudioError,
  updatePost,
} from "./posts";

const ACCOUNT = { id: "a1", platform: "x", provider: "composio" };

interface DbOptions {
  accounts?: unknown[];
  targets?: unknown[];
  post?: unknown;
  slots?: unknown[];
  /** Consumed one per `social_posts` select, so a lookup can miss then hit. */
  postReads?: unknown[];
  /** Thrown by the `social_posts` insert, like a driver error. */
  postInsertError?: unknown;
}

function mockDb(options: DbOptions = {}) {
  const postReads = options.postReads ? [...options.postReads] : undefined;
  const inserts: { table: string; values: unknown; scope: "pool" | "tx" }[] = [];
  const deletes: string[] = [];
  const updates: Record<string, unknown>[] = [];
  const selects: { table: string; scope: "pool" | "tx" }[] = [];
  const update = stubUpdate((patch) => {
    updates.push(patch);
    return [];
  });

  // The transaction handle is deliberately a different object from the pool
  // handle, and every query records which one it ran on.
  const handle = (scope: "pool" | "tx") => ({
    select: () => ({
      from: (table: Table) => {
        selects.push({ table: getTableName(table), scope });
        return stubRows(() => {
          switch (getTableName(table)) {
            case "social_accounts": return options.accounts ?? [];
            case "social_post_targets": return options.targets ?? [];
            case "social_posts":
              if (postReads) return [postReads.shift()].filter(Boolean);
              return options.post ? [options.post] : [];
            case "social_schedule_slots": return options.slots ?? [];
            case "site_settings": return [{ timezone: "Africa/Lagos" }];
            default: return [];
          }
        });
      },
    }),
    insert: (table: Table) => ({
      values: (values: unknown) => {
        inserts.push({ table: getTableName(table), values, scope });
        return Object.assign(Promise.resolve([]), {
          returning: async () => {
            if (getTableName(table) !== "social_posts") return [];
            if (options.postInsertError) throw options.postInsertError;
            return [{ id: "post-1" }];
          },
        });
      },
    }),
    update: () => ({ set: update }),
    delete: (table: Table) => ({
      where: async () => { deletes.push(getTableName(table)); },
    }),
  });

  const db = handle("pool");
  const tx = handle("tx");
  vi.mocked(getDb).mockReturnValue({
    ...db,
    transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback(tx),
  } as never);
  return { inserts, updates, deletes, selects };
}

beforeEach(() => {
  vi.clearAllMocks();
});

it("creates a draft post with resolved accounts and one media row per id", async () => {
  const { inserts, updates } = mockDb({ accounts: [ACCOUNT] });
  const input = postInput.parse({
    body: "Hello",
    targets: [
      { platform: "x", kind: "post", mediaIds: ["11111111-1111-4111-8111-111111111111"] },
      { platform: "x", kind: "thread", mediaIds: ["11111111-1111-4111-8111-111111111111"] },
    ],
  });

  await expect(createPost(input, "dashboard")).resolves.toEqual({ id: "post-1" });

  const post = inserts.find((entry) => entry.table === "social_posts")!.values as Record<string, unknown>;
  expect(post).toMatchObject({ status: "draft", source: "dashboard", scheduled_at: null });

  const targets = inserts.find((entry) => entry.table === "social_post_targets")!.values as Record<string, unknown>[];
  expect(targets).toHaveLength(2);
  expect(targets.every((target) => target.account_id === "a1" && target.status === "draft")).toBe(true);

  const media = inserts.find((entry) => entry.table === "social_post_media")!.values as Record<string, unknown>[];
  expect(media).toEqual([{ post_id: "post-1", media_id: "11111111-1111-4111-8111-111111111111", position: 0 }]);

  // Creation does not touch the master status a second time.
  expect(updates).toEqual([]);
});

it("schedules the post and its targets when a time is given", async () => {
  const { inserts } = mockDb({ accounts: [ACCOUNT] });
  const scheduledAt = "2026-12-08T09:00:00.000Z";
  await createPost(postInput.parse({
    body: "Hello",
    scheduledAt,
    targets: [{ platform: "x", kind: "post" }],
  }));

  const post = inserts.find((entry) => entry.table === "social_posts")!.values as Record<string, unknown>;
  expect(post).toMatchObject({ status: "scheduled", scheduled_at: scheduledAt });
  const [target] = inserts.find((entry) => entry.table === "social_post_targets")!.values as Record<string, unknown>[];
  expect(target).toMatchObject({ status: "scheduled", scheduled_at: scheduledAt });
});

it("persists the repeat interval when an evergreen post is created", async () => {
  const { inserts } = mockDb({ accounts: [ACCOUNT] });
  await createPost(postInput.parse({
    body: "Hello",
    recycleEveryDays: 7,
    targets: [{ platform: "x", kind: "post" }],
  }));

  const post = inserts.find((entry) => entry.table === "social_posts")!.values as Record<string, unknown>;
  expect(post).toMatchObject({ recycle_every_days: 7 });
});

it("clears the repeat interval when the patch turns it off", async () => {
  const { updates } = mockDb({ post: { id: "post-1", scheduled_at: null } });

  await updatePost("post-1", postPatchInput.parse({ recycleEveryDays: null }));

  expect(updates[0]).toEqual({ recycle_every_days: null });
});

it("recomputes the master status from the target rows", async () => {
  const { updates } = mockDb({ targets: [{ status: "published" }, { status: "failed" }] });

  await expect(recomputePostStatus("post-1")).resolves.toBe("partially_published");
  expect(updates).toEqual([{ status: "partially_published" }]);
});

it("cancels every non-terminal target and recomputes", async () => {
  const { updates } = mockDb({ targets: [{ status: "cancelled" }] });

  await cancelPost("post-1");

  expect(updates[0]).toEqual({ status: "cancelled" });
  expect(updates[1]).toEqual({ status: "cancelled" }); // recompute keeps the cancellation visible
});

it("assigns the next queue slot and returns the earliest time", async () => {
  const { updates } = mockDb({
    post: { id: "post-1", scheduled_at: null },
    targets: [{ id: "t1", platform: "x", account_id: "a1", scheduled_at: null, status: "draft" }],
    slots: [{ weekday: 3, time: "09:00", platform: null, account_id: null, capacity: 1, active: true }],
  });

  const at = await enqueueTargets("post-1");

  expect(at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
  expect(updates[0]).toMatchObject({ status: "scheduled", scheduled_at: at });
  expect(updates[1]).toMatchObject({ status: "scheduled", scheduled_at: at });
});

it("refuses to enqueue when no slot is free", async () => {
  mockDb({
    post: { id: "post-1", scheduled_at: null },
    targets: [{ id: "t1", platform: "x", account_id: "a1", scheduled_at: null, status: "draft" }],
    slots: [],
  });

  await expect(enqueueTargets("post-1")).rejects.toMatchObject({
    name: "StudioError",
    status: 409,
    message: "No queue slot is available.",
  } satisfies Partial<StudioError>);
});

it("refuses to edit a post with a published target", async () => {
  mockDb({ post: { id: "post-1", scheduled_at: null }, targets: [{ status: "published" }] });

  await expect(updatePost("post-1", { body: "Changed" })).rejects.toMatchObject({
    name: "StudioError",
    status: 409,
    message: "A post with published or publishing targets cannot be edited.",
  } satisfies Partial<StudioError>);
});

it("refuses to edit a post while a target is publishing", async () => {
  mockDb({ post: { id: "post-1", scheduled_at: null }, targets: [{ status: "publishing" }] });

  await expect(updatePost("post-1", { body: "Changed" })).rejects.toMatchObject({
    name: "StudioError",
    status: 409,
  } satisfies Partial<StudioError>);
});

it("deletes a post whose targets are all finished or pending", async () => {
  const { deletes } = mockDb({
    post: { id: "post-1" },
    targets: [{ status: "scheduled" }, { status: "failed" }],
  });

  await expect(deletePost("post-1")).resolves.toBeUndefined();
  expect(deletes).toEqual(["social_posts"]);
});

it("refuses to delete a post with a published target", async () => {
  const { deletes } = mockDb({ post: { id: "post-1" }, targets: [{ status: "published" }] });

  await expect(deletePost("post-1")).rejects.toMatchObject({
    name: "StudioError",
    status: 409,
    message: "A post with published or publishing targets cannot be deleted.",
  } satisfies Partial<StudioError>);
  expect(deletes).toEqual([]);
});

it("refuses to delete a post while a target is publishing", async () => {
  mockDb({ post: { id: "post-1" }, targets: [{ status: "publishing" }] });

  await expect(deletePost("post-1")).rejects.toMatchObject({
    name: "StudioError",
    status: 409,
  } satisfies Partial<StudioError>);
});

it("does not replace targets while one is publishing", async () => {
  const { deletes, inserts } = mockDb({
    post: { id: "post-1", scheduled_at: null },
    targets: [{ status: "publishing" }],
  });

  await expect(updatePost("post-1", postPatchInput.parse({ targets: [{ platform: "x", kind: "post" }] })))
    .rejects.toMatchObject({ name: "StudioError", status: 409 });
  expect(deletes).toEqual([]);
  expect(inserts).toEqual([]);
});

it("runs the target lookup and media insert on the update transaction", async () => {
  const mediaId = "11111111-1111-4111-8111-111111111111";
  const { inserts, selects } = mockDb({
    post: { id: "post-1", scheduled_at: null },
    accounts: [ACCOUNT],
  });

  await updatePost("post-1", postPatchInput.parse({
    targets: [{ platform: "x", kind: "post", mediaIds: [mediaId] }],
  }));

  expect(selects.find((entry) => entry.table === "social_accounts")?.scope).toBe("tx");
  const media = inserts.filter((entry) => entry.table === "social_post_media");
  expect(media).toHaveLength(1);
  expect(media[0].scope).toBe("tx");
  expect(media[0].values).toEqual([{ post_id: "post-1", media_id: mediaId, position: 0 }]);
});

it("does not delete a post while one is publishing", async () => {
  const { deletes } = mockDb({ post: { id: "post-1" }, targets: [{ status: "publishing" }] });

  await expect(deletePost("post-1")).rejects.toMatchObject({ name: "StudioError", status: 409 });
  expect(deletes).toEqual([]);
});

it("does not reschedule a target that is publishing", async () => {
  const { updates } = mockDb({
    targets: [{ id: "t1", post_id: "post-1", status: "publishing", scheduled_at: "2026-12-07T09:00:00.000Z" }],
  });

  await expect(rescheduleTarget("t1", "2026-12-10T09:00:00.000Z"))
    .rejects.toMatchObject({ name: "StudioError", status: 409, message: "This post can no longer be moved." });
  expect(updates).toEqual([]);
});

it("reschedules a pending target and moves the post to its next time", async () => {
  const { updates } = mockDb({
    targets: [{ id: "t1", post_id: "post-1", status: "scheduled", scheduled_at: "2026-12-07T09:00:00.000Z" }],
  });

  await expect(rescheduleTarget("t1", "2026-12-10T09:00:00.000Z")).resolves.toBe("post-1");
  expect(updates[0]).toMatchObject({ scheduled_at: "2026-12-10T09:00:00.000Z", status: "scheduled" });
});

it("reports a missing connected account as a 400 client error", async () => {
  mockDb({ accounts: [] });
  const input = postInput.parse({ body: "Hello", targets: [{ platform: "x", kind: "post" }] });

  await expect(createPost(input)).rejects.toMatchObject({
    name: "StudioError",
    status: 400,
    message: "Connect an account for X.",
  } satisfies Partial<StudioError>);
});

it("reports an ambiguous account choice as a 400 client error", async () => {
  mockDb({ accounts: [ACCOUNT, { ...ACCOUNT, id: "a2" }] });
  const input = postInput.parse({ body: "Hello", targets: [{ platform: "x", kind: "post" }] });

  await expect(createPost(input)).rejects.toMatchObject({
    name: "StudioError",
    status: 400,
    message: "Choose an account for X.",
  } satisfies Partial<StudioError>);
});

it("links a repurposed post to its article", async () => {
  const { inserts } = mockDb({ accounts: [ACCOUNT] });
  const input = postInput.parse({ body: "Hello", targets: [{ platform: "x", kind: "post" }] });

  await createPost(input, "article", { articleId: "11111111-1111-4111-8111-111111111111" });

  const post = inserts.find((entry) => entry.table === "social_posts")!.values as Record<string, unknown>;
  expect(post).toMatchObject({ article_id: "11111111-1111-4111-8111-111111111111", source: "article" });
});

it("replays a create with the same idempotency key", async () => {
  const { inserts } = mockDb({ accounts: [ACCOUNT], postReads: [undefined, { id: "post-1" }] });
  const input = postInput.parse({ body: "Hello", targets: [{ platform: "x", kind: "post" }] });

  const first = await createPost(input, "api", { idempotencyKey: "abc" });
  const second = await createPost(input, "api", { idempotencyKey: "abc" });

  expect(second.id).toBe(first.id);
  const postInserts = inserts.filter((entry) => entry.table === "social_posts");
  expect(postInserts).toHaveLength(1);
  expect(postInserts[0].values).toMatchObject({ idempotency_key: "abc", source: "api" });
});

it("re-reads the post when a concurrent create wins the idempotency key", async () => {
  mockDb({ accounts: [ACCOUNT], postReads: [undefined, { id: "post-9" }], postInsertError: { code: "23505" } });
  const input = postInput.parse({ body: "Hello", targets: [{ platform: "x", kind: "post" }] });

  await expect(createPost(input, "api", { idempotencyKey: "abc" })).resolves.toEqual({ id: "post-9" });
});

it("rethrows an insert error that is not the idempotency conflict", async () => {
  mockDb({ accounts: [ACCOUNT], postInsertError: { code: "23503" } });
  const input = postInput.parse({ body: "Hello", targets: [{ platform: "x", kind: "post" }] });

  await expect(createPost(input, "api", { idempotencyKey: "abc" })).rejects.toMatchObject({ code: "23503" });
});

it("brings pending targets forward for a publish now", async () => {
  const { updates } = mockDb({
    post: { id: "post-1" },
    targets: [{ status: "draft" }, { status: "failed" }, { status: "published" }],
  });

  await expect(publishPost("post-1")).resolves.toBeUndefined();

  expect(updates[0]).toMatchObject({ status: "scheduled", next_attempt_at: null });
  expect(updates[0].scheduled_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(updates[1]).toMatchObject({ status: "scheduled" });
});

it("refuses to publish a post with no targets", async () => {
  mockDb({ post: { id: "post-1" }, targets: [] });

  await expect(publishPost("post-1")).rejects.toMatchObject({
    name: "StudioError",
    status: 409,
    message: "Add at least one network before publishing.",
  } satisfies Partial<StudioError>);
});

it("refuses to publish when every target has been handled", async () => {
  mockDb({ post: { id: "post-1" }, targets: [{ status: "published" }, { status: "cancelled" }] });

  await expect(publishPost("post-1")).rejects.toMatchObject({
    name: "StudioError",
    status: 409,
    message: "Every network on this post has already been handled.",
  } satisfies Partial<StudioError>);
});

it("reports a missing post when publishing", async () => {
  mockDb();

  await expect(publishPost("post-1")).rejects.toMatchObject({ name: "StudioError", status: 404 });
});
