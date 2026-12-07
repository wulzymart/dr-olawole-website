"use server";

import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { socialPostTargets, socialPosts, socialScheduleSlots } from "@/lib/db/schema";
import { setSecret } from "@/lib/secrets";
import { slotsInput } from "@/lib/social/queue";
import { callbackUrl, connectToolkitSchema, disconnectAccount as removeAccount, listAccounts } from "@/lib/social/accounts";
import { composioRequest, ComposioError } from "@/lib/social/adapters/composio/client";
import { postInput, postPatchInput, resolveTargetAccounts, type TargetInput } from "@/lib/social/inputs";
import {
  cancelPost,
  createPost,
  deletePost,
  enqueueTargets,
  getPost,
  recomputePostStatus,
  StudioError,
  updatePost,
} from "@/lib/social/posts";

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
  const scheduledAt = new Date(parsed.data.scheduledAt).toISOString();
  const db = getDb();

  const [target] = await db.select().from(socialPostTargets).where(eq(socialPostTargets.id, parsed.data.targetId));
  if (!target) return fail("That post could not be found.");
  if (target.status !== "draft" && target.status !== "scheduled") {
    return fail("This post can no longer be moved.");
  }

  try {
    await db.transaction(async (tx) => {
      await tx.update(socialPostTargets)
        .set({ scheduled_at: scheduledAt, status: "scheduled" })
        .where(eq(socialPostTargets.id, target.id));

      const [upcoming] = await tx.select({ at: socialPostTargets.scheduled_at })
        .from(socialPostTargets)
        .where(and(
          eq(socialPostTargets.post_id, target.post_id),
          inArray(socialPostTargets.status, ["draft", "scheduled", "publishing"]),
          isNotNull(socialPostTargets.scheduled_at),
        ))
        .orderBy(asc(socialPostTargets.scheduled_at))
        .limit(1);
      if (upcoming?.at) {
        await tx.update(socialPosts).set({ scheduled_at: upcoming.at }).where(eq(socialPosts.id, target.post_id));
      }
    });
    await recomputePostStatus(target.post_id);
  } catch {
    return fail("Could not move the post. Try again.");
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
