import "server-only";
import { and, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db";
import {
  socialAccounts,
  socialPostMedia,
  socialPostTargets,
  socialPosts,
} from "@/lib/db/schema";
import { ComposioAdapter } from "./adapters/composio";
import { registerDirectAdapters } from "./adapters/direct/registry";
import { getAdapter, registerAdapter } from "./adapters/registry";
import type { PublishAdapter, PublishMedia, PublishResult } from "./adapters/types";
import { resolveTargetContent } from "./content";
import { targetMedia } from "./media";
import { notifyPublishFailure } from "./notify";
import { recordWorkerRun, recomputePostStatus } from "./posts";
import { retryDecision, type PublishFailure } from "./publish-state";
import { recycleDue } from "./recycle";
import type { Platform, TargetKind } from "./types";
import { enqueueEvent } from "./webhooks/dispatch";

/** How many due targets one worker run claims. */
export const CLAIM_LIMIT = 20;

/** A target stuck in `publishing` for this long is returned to the queue. */
const STUCK_TARGET_SQL = sql`now() - interval '15 minutes'`;

/**
 * Atomically claims due targets. `for update skip locked` lets concurrent
 * workers take different rows instead of blocking on the same ones.
 */
export function claimDueTargetsSql(limit: number): SQL {
  return sql`
    update social_post_targets set status = 'publishing', attempts = attempts + 1, updated_at = now()
    where id in (
      select id from social_post_targets
      where status = 'scheduled'
        and scheduled_at <= now()
        and (next_attempt_at is null or next_attempt_at <= now())
      order by scheduled_at
      for update skip locked
      limit ${limit}
    )
    returning *
  `;
}

/**
 * A claimed target row, optionally enriched with master text and account data.
 * The platform, kind and provider arrive from raw SQL, so they are strings
 * here and are narrowed when they reach the adapter registry.
 */
export interface WorkerTarget {
  id: string;
  post_id: string;
  platform: string;
  kind: string;
  content: string;
  title?: string | null;
  options: Record<string, unknown>;
  provider: string | null;
  account_id: string | null;
  provider_post_id: string | null;
  published_at?: string | null;
  attempts: number;
  /** Master post body, joined by the default claim. */
  body?: string | null;
  /** Master post link, merged into the publish options. */
  link_url?: string | null;
  /** Composio connected account id, joined by the default claim. */
  connected_account_id?: string | null;
  /** Platform-side account id, joined by the default claim. */
  external_id?: string | null;
}

type ClaimedRow = WorkerTarget & Record<string, unknown>;

export interface WorkerDeps {
  claim(): Promise<WorkerTarget[]>;
  adapterFor(target: WorkerTarget): PublishAdapter;
  mediaFor(postId: string): Promise<PublishMedia[]>;
  markPublished(id: string, result: PublishResult): Promise<unknown>;
  markRetry(id: string, at: string, error: PublishFailure): Promise<unknown>;
  markFailed(id: string, error: PublishFailure): Promise<unknown>;
  expireAccount(id: string): Promise<unknown>;
  recomputePost(postId: string): Promise<void>;
  recordLastRun(at: string): Promise<void>;
  now(): Date;
}

function providerOf(target: WorkerTarget): "composio" | "direct" {
  return target.provider === "direct" ? "direct" : "composio";
}

/** Reads a thrown publish failure without trusting its shape. */
function asFailure(error: unknown): PublishFailure {
  const record = typeof error === "object" && error !== null ? error as Record<string, unknown> : {};
  const message = error instanceof Error
    ? error.message
    : typeof record.message === "string" ? record.message : String(error);
  return {
    status: typeof record.status === "number" ? record.status : undefined,
    retryable: record.retryable === true,
    message,
  };
}

/**
 * Registers the adapters the worker ships with. Kept out of module scope so a
 * test can `resetAdapters()` and start from a known registry.
 */
export function registerBuiltInAdapters(): void {
  registerAdapter("composio:*", new ComposioAdapter());
}

async function claimDueTargets(): Promise<WorkerTarget[]> {
  const db = getDb();

  // Crash recovery: a target whose worker died mid-publish goes back to the
  // queue. The attempt was already counted by the claim.
  await db.update(socialPostTargets)
    .set({ status: "scheduled" })
    .where(and(eq(socialPostTargets.status, "publishing"), lt(socialPostTargets.updated_at, STUCK_TARGET_SQL)));

  const { rows } = await db.execute<ClaimedRow>(claimDueTargetsSql(CLAIM_LIMIT));
  const targets = rows as WorkerTarget[];
  if (targets.length === 0) return targets;

  const postIds = [...new Set(targets.map((target) => target.post_id))];
  const accountIds = [...new Set(targets.flatMap((target) => (target.account_id ? [target.account_id] : [])))];
  const [posts, accounts] = await Promise.all([
    db.select({ id: socialPosts.id, body: socialPosts.body, linkUrl: socialPosts.link_url })
      .from(socialPosts).where(inArray(socialPosts.id, postIds)),
    accountIds.length > 0
      ? db.select({
        id: socialAccounts.id,
        connectedAccountId: socialAccounts.connected_account_id,
        externalId: socialAccounts.external_id,
      }).from(socialAccounts).where(inArray(socialAccounts.id, accountIds))
      : Promise.resolve([]),
  ]);

  const postById = new Map(posts.map((post) => [post.id, post]));
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  return targets.map((target) => {
    const post = postById.get(target.post_id);
    const account = target.account_id ? accountById.get(target.account_id) : undefined;
    return {
      ...target,
      body: post?.body ?? "",
      link_url: post?.linkUrl ?? null,
      connected_account_id: account?.connectedAccountId ?? null,
      external_id: account?.externalId ?? null,
    };
  });
}

function defaultDeps(): WorkerDeps {
  registerBuiltInAdapters();
  registerDirectAdapters();
  return {
    claim: claimDueTargets,
    adapterFor: (target) => getAdapter(providerOf(target), target.platform as Platform),
    mediaFor: async (postId) => {
      const rows = await getDb().select({ mediaId: socialPostMedia.media_id })
        .from(socialPostMedia).where(eq(socialPostMedia.post_id, postId)).orderBy(socialPostMedia.position);
      return targetMedia(rows.map((row) => row.mediaId));
    },
    markPublished: async (id, result) => {
      const [target] = await getDb().update(socialPostTargets).set({
        status: "published",
        provider_post_id: result.providerPostId,
        ...(result.url ? { provider_url: result.url } : {}),
        published_at: result.publishedAt,
        error: null,
        next_attempt_at: null,
      }).where(eq(socialPostTargets.id, id)).returning({
        postId: socialPostTargets.post_id,
        platform: socialPostTargets.platform,
      });
      if (!target) return;
      try {
        await enqueueEvent("post.published", {
          postId: target.postId,
          platform: target.platform,
          providerPostId: result.providerPostId,
        });
      } catch (error) {
        // Webhooks are a side channel: a failure must never change the publish outcome.
        console.error("[webhooks] could not enqueue post.published:", error);
      }
    },
    markRetry: async (id, at, error) => {
      await getDb().update(socialPostTargets).set({
        status: "scheduled",
        next_attempt_at: at,
        error: error.message,
      }).where(eq(socialPostTargets.id, id));
    },
    markFailed: async (id, error) => {
      const [target] = await getDb().update(socialPostTargets).set({
        status: "failed",
        next_attempt_at: null,
        error: error.message,
      }).where(eq(socialPostTargets.id, id)).returning({
        postId: socialPostTargets.post_id,
        platform: socialPostTargets.platform,
        title: socialPostTargets.title,
      });
      if (!target) return;
      try {
        await enqueueEvent("post.failed", {
          postId: target.postId,
          platform: target.platform,
          error: error.message,
        });
      } catch (enqueueError) {
        console.error("[webhooks] could not enqueue post.failed:", enqueueError);
      }
      try {
        await notifyPublishFailure({
          platform: target.platform,
          title: target.title ?? "",
          error: error.message,
        });
      } catch (notifyError) {
        // The owner email is a side channel: it must never change the outcome.
        console.error("[social] failure notification failed:", notifyError);
      }
    },
    expireAccount: async (id) => {
      await getDb().update(socialAccounts).set({ status: "expired" }).where(eq(socialAccounts.id, id));
    },
    recomputePost: async (postId) => {
      await recomputePostStatus(postId);
    },
    recordLastRun: recordWorkerRun,
    now: () => new Date(),
  };
}

export interface WorkerResult {
  claimed: number;
  published: number;
  retried: number;
  failed: number;
}

export async function runWorker(deps: Partial<WorkerDeps> = {}): Promise<WorkerResult> {
  const worker: WorkerDeps = { ...defaultDeps(), ...deps };
  const now = worker.now();
  const targets = await worker.claim();

  let published = 0;
  let retried = 0;
  let failed = 0;
  const touched = new Set<string>();

  for (const target of targets) {
    touched.add(target.post_id);

    // A provider id means a previous attempt already published; never repost.
    if (target.provider_post_id) {
      await worker.markPublished(target.id, {
        providerPostId: target.provider_post_id,
        publishedAt: target.published_at ?? now.toISOString(),
      });
      published += 1;
      continue;
    }

    try {
      const media = await worker.mediaFor(target.post_id);
      const result = await worker.adapterFor(target).publish({
        targetId: target.id,
        platform: target.platform as Platform,
        kind: target.kind as TargetKind,
        text: resolveTargetContent(target.body ?? "", target),
        title: target.title ?? undefined,
        // Facebook (and others) publish the link alongside the caption.
        options: target.link_url
          ? { ...(target.options ?? {}), link: target.link_url }
          : target.options ?? {},
        media,
        account: {
          provider: providerOf(target),
          connectedAccountId: target.connected_account_id ?? "",
          externalId: target.external_id ?? null,
        },
      });
      await worker.markPublished(target.id, result);
      published += 1;
    } catch (error) {
      const failure = asFailure(error);
      const decision = retryDecision(failure, target.attempts, now);
      if (decision.action === "retry") {
        await worker.markRetry(target.id, decision.at, failure);
        retried += 1;
      } else {
        await worker.markFailed(target.id, failure);
        failed += 1;
        if (decision.accountExpired && target.account_id) {
          await worker.expireAccount(target.account_id);
        }
      }
    }
  }

  for (const postId of touched) {
    await worker.recomputePost(postId);
  }

  // Evergreen clones go out after the publishes of this run, so a post that
  // just published is seen with its new status. A failure here is a follow-up
  // problem: it must never lose the publish outcome.
  try {
    await recycleDue();
  } catch (error) {
    console.error("[social] recycle pass failed:", error);
  }

  await worker.recordLastRun(now.toISOString());

  return { claimed: targets.length, published, retried, failed };
}
