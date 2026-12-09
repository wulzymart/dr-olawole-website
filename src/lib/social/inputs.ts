import { z } from "zod";
import { PLATFORM_LABELS } from "./platforms";
import { PLATFORMS, TARGET_KINDS, type Platform } from "./types";

export const targetInput = z.object({
  platform: z.enum(PLATFORMS),
  kind: z.enum(TARGET_KINDS),
  accountId: z.uuid().optional(),
  content: z.string().max(63_206).default(""),
  title: z.string().max(300).optional(),
  mediaIds: z.array(z.uuid()).max(35).default([]),
  options: z.record(z.string(), z.unknown()).default({}),
});

export type TargetInput = z.infer<typeof targetInput>;
export type TargetDraft = z.input<typeof targetInput>;

const postFields = {
  title: z.string(),
  body: z.string(),
  linkUrl: z.url().nullable(),
  scheduledAt: z.iso.datetime().nullable(),
  tags: z.array(z.string()),
  targets: z.array(targetInput).min(1),
};

/** Days between repeats of an evergreen post. */
const recycleEveryDays = z.number().int().min(1).max(365);

export const postInput = z.object({
  title: postFields.title.default(""),
  body: postFields.body.default(""),
  linkUrl: postFields.linkUrl.default(null),
  scheduledAt: postFields.scheduledAt.default(null),
  tags: postFields.tags.default([]),
  targets: postFields.targets,
  recycleEveryDays: recycleEveryDays.optional(),
});

export type PostInput = z.infer<typeof postInput>;

export const postPatchInput = z.object({
  ...postFields,
  /** null turns the repeat off again. */
  recycleEveryDays: recycleEveryDays.nullable(),
}).partial();

export type PostPatchInput = z.infer<typeof postPatchInput>;

export function resolveTargetAccounts(
  targets: TargetDraft[],
  accounts: { id: string; platform: Platform }[],
): (TargetInput & { accountId: string })[] {
  return targets.map((target) => {
    const label = PLATFORM_LABELS[target.platform];
    const candidates = accounts.filter((account) => account.platform === target.platform);

    let accountId = target.accountId;
    if (accountId) {
      if (!candidates.some((account) => account.id === accountId)) {
        throw new Error(`The chosen account is not on ${label}.`);
      }
    } else if (candidates.length === 1) {
      accountId = candidates[0].id;
    } else if (candidates.length > 1) {
      throw new Error(`Choose an account for ${label}.`);
    } else {
      throw new Error(`Connect an account for ${label}.`);
    }

    return {
      platform: target.platform,
      kind: target.kind,
      accountId,
      content: target.content ?? "",
      title: target.title,
      mediaIds: target.mediaIds ?? [],
      options: target.options ?? {},
    };
  });
}
