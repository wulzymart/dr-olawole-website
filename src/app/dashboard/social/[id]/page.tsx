import { notFound } from "next/navigation";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { listEditorialMedia } from "@/lib/media/storage";
import { listAccounts } from "@/lib/social/accounts";
import { toComposerValues } from "@/lib/social/edit";
import { getPost } from "@/lib/social/posts";
import { PageHeader } from "@/components/dashboard/page-header";
import { Composer, type ComposerAccount } from "@/components/dashboard/social/composer";

export default async function EditSocialPostPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();

  const post = await getPost(id);
  if (!post) notFound();

  const [accounts, media, { site }] = await Promise.all([
    listAccounts(),
    listEditorialMedia("", undefined, 1),
    loadSettings(),
  ]);

  const composerAccounts: ComposerAccount[] = accounts.map((account) => ({
    id: account.id,
    platform: account.platform,
    displayName: account.display_name,
    username: account.username,
    avatarUrl: account.avatar_url,
  }));

  return (
    <>
      <PageHeader title="Edit post" description="Change the copy, networks or timing, then save." />
      <Composer
        accounts={composerAccounts}
        media={media.items}
        timezone={site.timezone}
        initial={toComposerValues(post)}
        postId={post.id}
      />
    </>
  );
}
