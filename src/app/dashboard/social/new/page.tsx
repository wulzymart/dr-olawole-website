import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { listEditorialMedia } from "@/lib/media/storage";
import { listAccounts } from "@/lib/social/accounts";
import { getIdea, ideaToComposerText } from "@/lib/social/ideas";
import { listHashtagSets, listTemplates } from "@/lib/social/library";
import { PageHeader } from "@/components/dashboard/page-header";
import { Composer, type ComposerAccount } from "@/components/dashboard/social/composer";

/** The composer prefill is capped so a huge query string cannot bloat the page. */
const MAX_PREFILL = 4000;

export default async function NewSocialPostPage({
  searchParams,
}: {
  searchParams: Promise<{ idea?: string | string[]; body?: string | string[] }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const ideaId = typeof params.idea === "string" ? params.idea : "";
  const body = typeof params.body === "string" ? params.body.slice(0, MAX_PREFILL) : "";
  const [accounts, media, { site }, idea, templates, hashtagSets] = await Promise.all([
    listAccounts(),
    listEditorialMedia("", undefined, 1),
    loadSettings(),
    // An invalid id would be a database error, so only real uuids are loaded.
    ideaId && z.uuid().safeParse(ideaId).success ? getIdea(ideaId) : Promise.resolve(null),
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
      <PageHeader title="New post" description="Write once, then tailor it for each network." />
      <Composer
        accounts={composerAccounts}
        media={media.items}
        timezone={site.timezone}
        initialBody={body || (idea ? ideaToComposerText(idea) : undefined)}
        initialPlatforms={idea?.platforms}
        templates={composerTemplates}
        hashtagSets={composerHashtagSets}
      />
    </>
  );
}
