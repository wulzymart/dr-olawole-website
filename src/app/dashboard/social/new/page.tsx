import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { listEditorialMedia } from "@/lib/media/storage";
import { listAccounts } from "@/lib/social/accounts";
import { getIdea, ideaToComposerText } from "@/lib/social/ideas";
import { PageHeader } from "@/components/dashboard/page-header";
import { Composer, type ComposerAccount } from "@/components/dashboard/social/composer";

export default async function NewSocialPostPage({
  searchParams,
}: {
  searchParams: Promise<{ idea?: string | string[] }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const ideaId = typeof params.idea === "string" ? params.idea : "";
  const [accounts, media, { site }, idea] = await Promise.all([
    listAccounts(),
    listEditorialMedia("", undefined, 1),
    loadSettings(),
    // An invalid id would be a database error, so only real uuids are loaded.
    ideaId && z.uuid().safeParse(ideaId).success ? getIdea(ideaId) : Promise.resolve(null),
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
      <Composer
        accounts={composerAccounts}
        media={media.items}
        timezone={site.timezone}
        initialBody={idea ? ideaToComposerText(idea) : undefined}
        initialPlatforms={idea?.platforms}
      />
    </>
  );
}
