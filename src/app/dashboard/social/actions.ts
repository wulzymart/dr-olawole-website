"use server";

import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { AiCompletionError } from "@/lib/ai/complete";
import { apiKeyInput } from "@/lib/api/key-input";
import { createApiKeyRecord, revokeApiKeyRecord } from "@/lib/api/key-service";
import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { getDb } from "@/lib/db";
import { postgresCode } from "@/lib/db/errors";
import { socialAccounts, socialFeeds, socialInboxItems, socialPostTargets, socialPosts, socialScheduleSlots } from "@/lib/db/schema";
import { setSecret } from "@/lib/secrets";
import { slotsInput } from "@/lib/social/queue";
import {
  callbackUrl,
  connectToolkitSchema,
  disconnectAccount as removeAccount,
  EXTERNAL_ID_MAX_LENGTH,
  listAccounts,
  setAccountExternalId,
} from "@/lib/social/accounts";
import { composioRequest, ComposioError } from "@/lib/social/adapters/composio/client";
import { registerBuiltInEngagementAdapters } from "@/lib/social/adapters/composio/engagement/adapter";
import { getEngagementAdapter } from "@/lib/social/adapters/registry";
import { AiReplyError } from "@/lib/social/ai/contracts";
import { parseScheduledCsv, type CsvRow } from "@/lib/social/csv";
import { postInput, postPatchInput, resolveTargetAccounts, type TargetInput } from "@/lib/social/inputs";
import { createIdea as createIdeaRecord, ideaInput, ideaToComposerText, markIdeaUsed } from "@/lib/social/ideas";
import {
  createHashtagSet as createHashtagSetRecord,
  createTemplate as createTemplateRecord,
  deleteHashtagSet as deleteHashtagSetRecord,
  deleteTemplate as deleteTemplateRecord,
  hashtagSetInput,
  templateInput,
} from "@/lib/social/library";
import {
  cancelPost,
  createPost,
  deletePost,
  enqueueTargets,
  getPost,
  rescheduleTarget as moveTarget,
  StudioError,
  updatePost,
} from "@/lib/social/posts";
import { canReply, inboxRecordOf, providerOf } from "@/lib/social/inbox";
import { articleToSocialDrafts } from "@/lib/social/repurpose";
import { socialPostToArticleDraft } from "@/lib/social/expand";
import { PLATFORMS, type Platform } from "@/lib/social/types";

export type SocialActionResult =
  | { ok: true; message?: string; url?: string }
  | { ok: false; error: string };

const ok = (message?: string, extra: { url?: string } = {}): SocialActionResult => ({ ok: true, message, ...extra });
const fail = (error: string): SocialActionResult => ({ ok: false, error });
const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? "Check the form and try again.";

const ACCOUNTS_PATH = "/dashboard/social/accounts";
const CALENDAR_PATH = "/dashboard/social";
const AUTH_CONFIGS_PATH = "/auth_configs";
const CONNECT_LINK_PATH = "/connected_accounts/link";

/** The site origin for the Composio callback, from the request that posted the action. */
async function siteOrigin(): Promise<string> {
  const h = await headers();
  const origin = h.get("origin");
  if (origin) return origin;
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  return `${h.get("x-forwarded-proto") ?? "http"}://${host}`;
}

/** Starts the Composio OAuth flow and returns the URL the browser must visit. */
export async function connectAccount(formData: FormData): Promise<SocialActionResult> {
  const { user } = await requireAdmin();
  const parsed = connectToolkitSchema.safeParse({ platform: formData.get("platform") });
  if (!parsed.success) return fail("Choose a network to connect.");
  const { platform } = parsed.data;

  try {
    const configs = await composioRequest<{ items?: { id: string; is_disabled?: boolean }[] }>(
      `${AUTH_CONFIGS_PATH}?toolkit_slug=${encodeURIComponent(platform)}`,
    );
    const config = (configs.items ?? []).find((item) => !item.is_disabled) ?? configs.items?.[0];
    if (!config) {
      return fail(`Composio has no auth config for ${platform}. Create one in the Composio dashboard, then try again.`);
    }
    const link = await composioRequest<{ redirect_url?: string }>(CONNECT_LINK_PATH, {
      method: "POST",
      body: JSON.stringify({
        auth_config_id: config.id,
        user_id: user.id,
        callback_url: callbackUrl(await siteOrigin(), platform),
      }),
    });
    if (!link.redirect_url) return fail("Composio did not return a connection link. Try again.");
    return ok(undefined, { url: link.redirect_url });
  } catch (error) {
    return fail(error instanceof ComposioError ? error.message : "Could not start the connection. Try again.");
  }
}

/**
 * Hands the browser the direct-connect route for one network. The OAuth
 * handshake itself runs in the route handler, where it can redirect.
 */
export async function startDirectConnect(platform: Platform): Promise<SocialActionResult> {
  await requireAdmin();
  if (!(PLATFORMS as readonly string[]).includes(platform)) return fail("Choose a network to connect.");
  return ok(undefined, { url: `/api/social/oauth/${platform}` });
}

/** Destructive: removes the account. Post targets and slots keep their history with no account. */
export async function disconnectAccount(id: string): Promise<SocialActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return fail("That account could not be found.");
  try {
    await removeAccount(id);
  } catch {
    return fail("Could not disconnect the account. Try again.");
  }
  revalidatePath(ACCOUNTS_PATH);
  return ok("Account disconnected. Published history is kept.");
}

/**
 * Stores the platform-side account id a network's publish mapping needs.
 * The owner can set it by hand when Composio does not expose it.
 */
export async function saveAccountExternalId(id: string, value: string): Promise<SocialActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return fail("That account could not be found.");
  const externalId = typeof value === "string" ? value.trim() : "";
  if (externalId.length > EXTERNAL_ID_MAX_LENGTH) {
    return fail(`A platform account id can be at most ${EXTERNAL_ID_MAX_LENGTH} characters.`);
  }
  try {
    await setAccountExternalId(id, externalId || null);
  } catch {
    return fail("Could not save the platform account id. Try again.");
  }
  revalidatePath(ACCOUNTS_PATH);
  return ok(externalId ? "Platform account id saved" : "Platform account id cleared");
}

export async function saveComposioKey(raw: string): Promise<SocialActionResult> {
  await requireAdmin();
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return fail("Enter your Composio API key.");
  if (value.length > 500) return fail("That key is too long. Check you pasted the right value.");
  try {
    await setSecret("composio_api_key", value);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "";
    if (/SETTINGS_ENCRYPTION_KEY/.test(msg)) {
      return fail("The encryption key is missing on the server. Add SETTINGS_ENCRYPTION_KEY to the environment, then try again.");
    }
    return fail("Could not save the Composio key. Try again.");
  }
  revalidatePath(ACCOUNTS_PATH);
  return ok("Composio key saved securely");
}

/** Replaces the whole queue with the rows from the editor. */
export async function saveQueueSlots(raw: unknown): Promise<SocialActionResult> {
  await requireAdmin();
  const parsed = slotsInput.safeParse(raw);
  if (!parsed.success) return fail(firstIssue(parsed.error));
  try {
    await getDb().transaction(async (tx) => {
      await tx.delete(socialScheduleSlots);
      if (parsed.data.length) {
        await tx.insert(socialScheduleSlots).values(parsed.data.map((slot) => ({
          weekday: slot.weekday,
          time: slot.time,
          platform: slot.platform,
          account_id: slot.accountId,
          capacity: slot.capacity,
          active: slot.active,
        })));
      }
    });
  } catch {
    return fail("Could not save the queue. Try again.");
  }
  revalidatePath(ACCOUNTS_PATH);
  return ok("Queue saved");
}

const CREATE_MODES = ["draft", "schedule", "queue", "now"] as const;
type CreateMode = (typeof CREATE_MODES)[number];

const createSocialPostInput = postInput.extend({
  mode: z.enum(CREATE_MODES).default("draft"),
});

const CREATE_MESSAGES: Record<CreateMode, string> = {
  draft: "Draft saved",
  schedule: "Post scheduled",
  queue: "Added to the queue",
  now: "Publishing now",
};

/**
 * Creates a post from the composer and applies the chosen delivery mode:
 * a draft, a scheduled post, the next queue slots, or immediate publishing.
 */
export async function createSocialPost(raw: unknown): Promise<SocialActionResult> {
  await requireAdmin();
  const parsed = createSocialPostInput.safeParse(raw);
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const { mode, ...post } = parsed.data;

  if (mode === "schedule" && !post.scheduledAt) return fail("Choose a date and time to schedule this post.");

  const accounts = await listAccounts().catch(() => null);
  if (!accounts) return fail("Could not load your accounts. Try again.");
  let targets: TargetInput[];
  try {
    targets = resolveTargetAccounts(post.targets, accounts);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Choose an account for each network.");
  }

  const scheduledAt = mode === "schedule" ? post.scheduledAt : null;
  let id: string;
  try {
    ({ id } = await createPost({ ...post, scheduledAt, targets }, "dashboard"));
  } catch {
    return fail("Could not save the post. Try again.");
  }

  if (mode === "queue") {
    try {
      await enqueueTargets(id);
    } catch (error) {
      const reason = error instanceof StudioError ? error.message : "The queue could not be read.";
      return fail(`Saved as a draft, but it was not queued. ${reason}`);
    }
  }

  if (mode === "now") {
    const at = new Date().toISOString();
    try {
      await getDb().transaction(async (tx) => {
        await tx.update(socialPostTargets)
          .set({ scheduled_at: at, status: "scheduled" })
          .where(eq(socialPostTargets.post_id, id));
        await tx.update(socialPosts)
          .set({ scheduled_at: at, status: "scheduled" })
          .where(eq(socialPosts.id, id));
      });
    } catch {
      return fail("Saved as a draft, but it could not be published now. Try again from the calendar.");
    }
  }

  revalidatePath(CALENDAR_PATH);
  return ok(CREATE_MESSAGES[mode]);
}

const rescheduleInput = z.object({
  targetId: z.uuid(),
  scheduledAt: z.iso.datetime(),
});

/** Moves one target to a new time, then re-derives the post's position and status. */
export async function rescheduleTarget(raw: { targetId: string; scheduledAt: string }): Promise<SocialActionResult> {
  await requireAdmin();
  const parsed = rescheduleInput.safeParse(raw);
  if (!parsed.success) return fail("That post could not be moved. Refresh the calendar and try again.");

  try {
    await moveTarget(parsed.data.targetId, parsed.data.scheduledAt);
  } catch (error) {
    return fail(error instanceof StudioError ? error.message : "Could not move the post. Try again.");
  }

  revalidatePath(CALENDAR_PATH);
  return ok("Post moved");
}

const updateSocialPostInput = postPatchInput.extend({
  id: z.uuid(),
});

/**
 * Saves an edit to a saved post. Only the fields the composer sent are
 * patched, so an untouched schedule or link keeps its stored value.
 */
export async function updateSocialPost(raw: unknown): Promise<SocialActionResult> {
  await requireAdmin();
  const parsed = updateSocialPostInput.safeParse(raw);
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const { id, ...patch } = parsed.data;

  try {
    await updatePost(id, patch);
  } catch (error) {
    return fail(error instanceof StudioError ? error.message : "Could not save the post. Try again.");
  }

  revalidatePath(CALENDAR_PATH);
  revalidatePath(`${CALENDAR_PATH}/${id}`);
  return ok("Post updated");
}

/** Cancels every target of a post that is not already publishing or finished. */
export async function cancelSocialPost(id: string): Promise<SocialActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return fail("That post could not be found.");
  const post = await getPost(id).catch(() => null);
  if (!post) return fail("That post could not be found.");

  try {
    await cancelPost(id);
  } catch {
    return fail("Could not cancel the post. Try again.");
  }

  revalidatePath(CALENDAR_PATH);
  revalidatePath(`${CALENDAR_PATH}/${id}`);
  return ok("Post cancelled");
}

/** Destructive: removes a post that has no published or publishing targets. */
export async function deleteSocialPost(id: string): Promise<SocialActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return fail("That post could not be found.");

  try {
    await deletePost(id);
  } catch (error) {
    return fail(error instanceof StudioError ? error.message : "Could not delete the post. Try again.");
  }

  revalidatePath(CALENDAR_PATH);
  revalidatePath(`${CALENDAR_PATH}/${id}`);
  return ok("Post deleted");
}

/** Target statuses a "publish now" brings forward; live publishes and history stay untouched. */
const PUBLISH_NOW_STATUSES = ["draft", "scheduled", "failed"] as const;

/**
 * Brings a post's pending targets forward to now so the worker publishes them
 * on its next run. Requires at least one target that can still publish.
 */
export async function publishSocialPostNow(id: string): Promise<SocialActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return fail("That post could not be found.");
  const post = await getPost(id).catch(() => null);
  if (!post) return fail("That post could not be found.");
  if (post.targets.length === 0) return fail("Add at least one network before publishing.");

  const pending = post.targets.filter((target) =>
    (PUBLISH_NOW_STATUSES as readonly string[]).includes(target.status));
  if (pending.length === 0) return fail("Every network on this post has already been handled.");

  const at = new Date().toISOString();
  try {
    await getDb().transaction(async (tx) => {
      await tx.update(socialPostTargets)
        .set({ scheduled_at: at, status: "scheduled", next_attempt_at: null })
        .where(and(
          eq(socialPostTargets.post_id, id),
          inArray(socialPostTargets.status, [...PUBLISH_NOW_STATUSES]),
        ));
      await tx.update(socialPosts)
        .set({ scheduled_at: at, status: "scheduled" })
        .where(eq(socialPosts.id, id));
    });
  } catch {
    return fail("Could not publish the post now. Try again.");
  }

  revalidatePath(CALENDAR_PATH);
  revalidatePath(`${CALENDAR_PATH}/${id}`);
  return ok("Publishing now");
}

/* ------------------------------------------------------------------ */
/* Developer: API keys                                                 */
/* ------------------------------------------------------------------ */

const DEVELOPER_PATH = "/dashboard/social/developer";

export type ApiKeyActionResult =
  | { ok: true; key?: string }
  | { ok: false; error: string };

/** Creates a key and returns its plaintext exactly once; the page only keeps the prefix. */
export async function createApiKey(raw: unknown): Promise<ApiKeyActionResult> {
  await requireAdmin();
  const parsed = apiKeyInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };

  try {
    const { key } = await createApiKeyRecord(parsed.data);
    revalidatePath(DEVELOPER_PATH);
    return { ok: true, key };
  } catch {
    return { ok: false, error: "Could not create the key. Try again." };
  }
}

/** Destructive: every app using the key stops working immediately. */
export async function revokeApiKey(id: string): Promise<ApiKeyActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "That key could not be found." };

  try {
    await revokeApiKeyRecord(id);
  } catch {
    return { ok: false, error: "Could not revoke the key. Try again." };
  }
  revalidatePath(DEVELOPER_PATH);
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Ideas                                                              */
/* ------------------------------------------------------------------ */

const IDEAS_PATH = "/dashboard/social/ideas";

/** Marks an idea used and hands its plain text to the composer. */
export async function useIdea(id: string): Promise<SocialActionResult & { text?: string }> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return fail("That idea could not be found.");

  try {
    const idea = await markIdeaUsed(id);
    if (!idea) return fail("That idea could not be found.");
    revalidatePath(IDEAS_PATH);
    return { ok: true, message: "Idea ready in the composer", text: ideaToComposerText(idea) };
  } catch {
    return fail("Could not use the idea. Try again.");
  }
}

/** Captures one idea from the ideas page. */
export async function createIdea(raw: unknown): Promise<SocialActionResult> {
  await requireAdmin();
  const parsed = ideaInput.safeParse(raw);
  if (!parsed.success) return fail(firstIssue(parsed.error));

  try {
    await createIdeaRecord(parsed.data);
  } catch {
    return fail("Could not save the idea. Try again.");
  }
  revalidatePath(IDEAS_PATH);
  return ok("Idea saved");
}

/* ------------------------------------------------------------------ */
/* Library: templates and hashtag sets                                 */
/* ------------------------------------------------------------------ */

export async function createTemplate(raw: unknown): Promise<SocialActionResult> {
  await requireAdmin();
  const parsed = templateInput.safeParse(raw);
  if (!parsed.success) return fail(firstIssue(parsed.error));

  try {
    await createTemplateRecord(parsed.data);
  } catch {
    return fail("Could not save the template. Try again.");
  }
  revalidatePath(IDEAS_PATH);
  return ok("Template saved");
}

/** Destructive: removes a template from the library. */
export async function deleteTemplate(id: string): Promise<SocialActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return fail("That template could not be found.");

  try {
    await deleteTemplateRecord(id);
  } catch {
    return fail("Could not delete the template. Try again.");
  }
  revalidatePath(IDEAS_PATH);
  return ok("Template deleted");
}

export async function createHashtagSet(raw: unknown): Promise<SocialActionResult> {
  await requireAdmin();
  const parsed = hashtagSetInput.safeParse(raw);
  if (!parsed.success) return fail(firstIssue(parsed.error));

  try {
    await createHashtagSetRecord(parsed.data);
  } catch {
    return fail("Could not save the hashtag set. Try again.");
  }
  revalidatePath(IDEAS_PATH);
  return ok("Hashtag set saved");
}

/** Destructive: removes a hashtag set from the library. */
export async function deleteHashtagSet(id: string): Promise<SocialActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return fail("That hashtag set could not be found.");

  try {
    await deleteHashtagSetRecord(id);
  } catch {
    return fail("Could not delete the hashtag set. Try again.");
  }
  revalidatePath(IDEAS_PATH);
  return ok("Hashtag set deleted");
}

/* ------------------------------------------------------------------ */
/* Articles                                                           */
/* ------------------------------------------------------------------ */

export type RepurposeActionResult = SocialActionResult & { postIds?: string[] };

/**
 * Turns a published article into draft social posts, one per generated
 * draft. Nothing is published: every post lands in the calendar as a draft.
 */
export async function repurposeArticle(id: string): Promise<RepurposeActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return fail("That article could not be found.");

  try {
    const { postIds } = await articleToSocialDrafts(id);
    revalidatePath(CALENDAR_PATH);
    const count = postIds.length;
    return { ok: true, message: `${count} social draft${count === 1 ? "" : "s"} created`, postIds };
  } catch (error) {
    if (error instanceof StudioError || error instanceof AiCompletionError || error instanceof AiReplyError) {
      return fail(error.message);
    }
    return fail("Could not draft social posts from this article. Try again.");
  }
}

/* ------------------------------------------------------------------ */
/* Expand                                                             */
/* ------------------------------------------------------------------ */

export type ExpandActionResult = SocialActionResult & { articleId?: string };

/**
 * Expands a saved social post into an article draft. Nothing is published:
 * the article opens in the editor as a draft for review.
 */
export async function expandSocialPost(id: string): Promise<ExpandActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return fail("That post could not be found.");

  try {
    const { articleId } = await socialPostToArticleDraft(id);
    revalidatePath("/dashboard/articles");
    return { ok: true, message: "Article draft created", articleId };
  } catch (error) {
    if (error instanceof StudioError || error instanceof AiCompletionError || error instanceof AiReplyError) {
      return fail(error.message);
    }
    return fail("Could not expand this post into an article. Try again.");
  }
}

/* ------------------------------------------------------------------ */
/* Inbox                                                               */
/* ------------------------------------------------------------------ */

const INBOX_PATH = "/dashboard/social/inbox";

/** Flips one inbox item's read flag and reports the new state. */
export async function markInboxRead(id: string): Promise<SocialActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return fail("That inbox item could not be found.");

  let read: boolean;
  try {
    const [row] = await getDb().update(socialInboxItems)
      .set({ read: sql`not ${socialInboxItems.read}` })
      .where(eq(socialInboxItems.id, id))
      .returning({ read: socialInboxItems.read });
    if (!row) return fail("That inbox item could not be found.");
    read = row.read;
  } catch {
    return fail("Could not update the inbox item. Try again.");
  }

  revalidatePath(INBOX_PATH);
  return ok(read ? "Marked as read" : "Marked as unread");
}

const replyInput = z.object({
  id: z.uuid(),
  body: z.string().trim().min(1).max(2000),
});

/**
 * Sends a reply through the platform adapter, then stores it on the item.
 * The stored reply is written only after the platform accepted it.
 */
export async function replyToInboxItem(raw: unknown): Promise<SocialActionResult> {
  await requireAdmin();
  const parsed = replyInput.safeParse(raw);
  if (!parsed.success) return fail("Write a reply between 1 and 2000 characters.");

  const [row] = await getDb().select({
    id: socialInboxItems.id,
    platform: socialInboxItems.platform,
    kind: socialInboxItems.kind,
    external_id: socialInboxItems.external_id,
    author_name: socialInboxItems.author_name,
    author_avatar: socialInboxItems.author_avatar,
    body: socialInboxItems.body,
    permalink: socialInboxItems.permalink,
    parent_external_id: socialInboxItems.parent_external_id,
    received_at: socialInboxItems.received_at,
    provider: socialAccounts.provider,
  })
    .from(socialInboxItems)
    .innerJoin(socialAccounts, eq(socialInboxItems.account_id, socialAccounts.id))
    .where(eq(socialInboxItems.id, parsed.data.id))
    .limit(1);

  if (!row) return fail("That inbox item could not be found.");

  registerBuiltInEngagementAdapters();
  const adapter = getEngagementAdapter(providerOf(row.provider), row.platform);
  if (!adapter || !canReply(adapter, { kind: row.kind, platform: row.platform })) {
    return fail("This network cannot reply to this item here. Open it on the network instead.");
  }
  const send = adapter.reply;
  if (typeof send !== "function") {
    return fail("This network cannot reply to this item here. Open it on the network instead.");
  }

  try {
    await send.call(adapter, inboxRecordOf(row), parsed.data.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/reply tool/i.test(message)) {
      return fail("This network has no reply tool in the studio yet. Open the item on the network to answer it.");
    }
    return fail("The reply could not be sent. Check that the account is still connected, then try again.");
  }

  try {
    await getDb().update(socialInboxItems)
      .set({ replied_at: new Date().toISOString(), reply_body: parsed.data.body })
      .where(eq(socialInboxItems.id, row.id));
  } catch {
    return fail("The reply was sent but could not be saved here. Refresh the inbox to check it.");
  }

  revalidatePath(INBOX_PATH);
  return ok("Reply sent");
}

/* ------------------------------------------------------------------ */
/* RSS feeds                                                          */
/* ------------------------------------------------------------------ */

const rssFeedInput = z.object({
  url: z.url().max(2000),
  platforms: z.array(z.enum(PLATFORMS)).min(1),
  template: z.string().max(5000).default(""),
});

/** Adds a feed whose new items become drafts for the chosen channels. */
export async function addRssFeed(raw: unknown): Promise<SocialActionResult> {
  await requireAdmin();
  const parsed = rssFeedInput.safeParse(raw);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Check the feed and try again.");

  try {
    await getDb().insert(socialFeeds).values({
      url: parsed.data.url.trim(),
      targets: parsed.data.platforms.map((platform) => ({ platform, kind: "post" as const })),
      template: parsed.data.template,
    });
  } catch (error) {
    if (postgresCode(error) === "23505") return fail("That feed is already added.");
    return fail("Could not add the feed. Try again.");
  }

  revalidatePath(ACCOUNTS_PATH);
  return ok("Feed added. New items become drafts.");
}

/** Destructive: removes a feed. Drafts it already created are kept. */
export async function deleteRssFeed(id: string): Promise<SocialActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return fail("That feed could not be found.");

  try {
    await getDb().delete(socialFeeds).where(eq(socialFeeds.id, id));
  } catch {
    return fail("Could not remove the feed. Try again.");
  }

  revalidatePath(ACCOUNTS_PATH);
  return ok("Feed removed");
}

/* ------------------------------------------------------------------ */
/* Bulk CSV import                                                     */
/* ------------------------------------------------------------------ */

export interface CsvImportSummary {
  created: number;
  /** Rows that parsed but were not scheduled (already imported, no account, or a save failure). */
  skipped: number;
  errors: { line: number; message: string }[];
}

/**
 * A stable identity for one CSV row: the same time, network, kind and content
 * always produce the same key, so retrying an import never duplicates a post.
 * Fixing a row's content changes the key and lets it be created.
 */
function csvIdempotencyKey(row: CsvRow): string {
  const content = createHash("sha256").update(row.content).digest("hex");
  return `csv:${row.scheduledAt}:${row.platform}:${row.kind}:${content}`;
}

/**
 * Schedules one post per valid CSV row and never publishes anything. Rows
 * with a bad line, no connected account or a failed save are reported by line
 * and skipped, so one bad row does not stop the rest of the file. Rows already
 * imported are skipped too: each carries a deterministic idempotency key.
 */
export async function importCsv(raw: string): Promise<CsvImportSummary> {
  await requireAdmin();
  if (typeof raw !== "string" || !raw.trim()) {
    return { created: 0, skipped: 0, errors: [{ line: 1, message: "Paste a CSV or choose a file first." }] };
  }

  const { site } = await loadSettings();
  const { rows, errors } = parseScheduledCsv(raw, site.timezone);

  const accounts = await listAccounts().catch(() => null);
  if (!accounts) {
    return {
      created: 0,
      skipped: rows.length,
      errors: [...errors, { line: 1, message: "Could not load your accounts. Try again." }],
    };
  }

  // The UI keeps the CSV after a partial import, so a retry sees the rows that
  // already went in. Their keys are skipped here; the unique idempotency index
  // still guards the gap between this lookup and the insert.
  const existingKeys = new Set<string>();
  const keys = rows.map(csvIdempotencyKey);
  if (keys.length > 0) {
    try {
      const stored = await getDb()
        .select({ key: socialPosts.idempotency_key })
        .from(socialPosts)
        .where(inArray(socialPosts.idempotency_key, keys));
      stored.forEach((row) => {
        if (row.key) existingKeys.add(row.key);
      });
    } catch {
      // Without the lookup the unique index still prevents duplicates; only the counts may drift.
    }
  }

  let created = 0;
  let skipped = 0;
  for (const row of rows) {
    const key = csvIdempotencyKey(row);
    if (existingKeys.has(key)) {
      skipped += 1;
      continue;
    }

    let target: TargetInput & { accountId: string };
    try {
      [target] = resolveTargetAccounts([{ platform: row.platform, kind: row.kind, content: row.content }], accounts);
    } catch (error) {
      skipped += 1;
      errors.push({
        line: row.line,
        message: error instanceof Error ? error.message : "Connect an account for this network.",
      });
      continue;
    }

    try {
      await createPost({
        title: "",
        body: row.content,
        linkUrl: null,
        scheduledAt: row.scheduledAt,
        tags: [],
        targets: [target],
      }, "dashboard", { idempotencyKey: key });
      existingKeys.add(key);
      created += 1;
    } catch (error) {
      skipped += 1;
      errors.push({
        line: row.line,
        message: error instanceof StudioError ? error.message : "Could not save this row.",
      });
    }
  }

  if (created > 0) revalidatePath(CALENDAR_PATH);
  errors.sort((a, b) => a.line - b.line);
  return { created, skipped, errors };
}
