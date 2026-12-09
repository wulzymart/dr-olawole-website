import { notFound } from "next/navigation";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { listEditorialMedia } from "@/lib/media/storage";
import { listAccounts } from "@/lib/social/accounts";
import { toComposerValues } from "@/lib/social/edit";
import { listHashtagSets, listTemplates } from "@/lib/social/library";
import { getPost } from "@/lib/social/posts";
import { PageHeader } from "@/components/dashboard/page-header";
import { Composer, type ComposerAccount } from "@/components/dashboard/social/composer";

export default async function EditSocialPostPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();

  const post = await getPost(id);
  if (!post) notFound();

  // A published or live-publishing target makes the post read-only.
  const locked = post.targets.some((target) =>
    target.status === "published" || target.status === "publishing");

  const [accounts, media, { site }, templates, hashtagSets] = await Promise.all([
    listAccounts(),
    listEditorialMedia("", undefined, 1),
    loadSettings(),
    listTemplates(),
    listHashtagSets(),
  ]);

  const composerAccounts: ComposerAccount[] = accounts.map((account) => ({
    id: account.id,
    platform: account.platform,
    displayName: account.display_name,
    username: account.username,
    avatarUrl: account.avatar_url,
  }));
  const composerTemplates = templates.map((template) => ({
    id: template.id,
    name: template.name,
    body: template.body,
  }));
  const composerHashtagSets = hashtagSets.map((set) => ({ id: set.id, name: set.name, tags: set.tags }));

  return (
    <>
      <PageHeader title="Edit post" description="Change the copy, networks or timing, then save." />
      <Composer
        accounts={composerAccounts}
        media={media.items}
        timezone={site.timezone}
        initial={toComposerValues(post)}
        postId={post.id}
        locked={locked}
        templates={composerTemplates}
        hashtagSets={composerHashtagSets}
      />
    </>
  );
}
