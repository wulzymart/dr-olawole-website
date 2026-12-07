import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { listEditorialMedia } from "@/lib/media/storage";
import { listAccounts } from "@/lib/social/accounts";
import { PageHeader } from "@/components/dashboard/page-header";
import { Composer, type ComposerAccount } from "@/components/dashboard/social/composer";

export default async function NewSocialPostPage() {
  await requireAdmin();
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
      <PageHeader title="New post" description="Write once, then tailor it for each network." />
      <Composer accounts={composerAccounts} media={media.items} timezone={site.timezone} />
    </>
  );
}
