import { requireAdmin } from "@/lib/auth";
import { listIdeas } from "@/lib/social/ideas";
import { listHashtagSets, listTemplates } from "@/lib/social/library";
import { TARGET_KINDS, type TargetKind } from "@/lib/social/types";
import { PageHeader } from "@/components/dashboard/page-header";
import {
  IdeasManager,
  type HashtagSetSummary,
  type IdeaSummary,
  type TemplateSummary,
} from "@/components/dashboard/social/ideas-manager";

export default async function SocialIdeasPage() {
  await requireAdmin();
  const [ideas, templates, hashtagSets] = await Promise.all([
    listIdeas(),
    listTemplates(),
    listHashtagSets(),
  ]);

  const ideaSummaries: IdeaSummary[] = ideas.map((idea) => ({
    id: idea.id,
    title: idea.title,
    notes: idea.notes,
    platforms: idea.platforms,
    status: idea.status,
    tags: idea.tags,
  }));
  const templateSummaries: TemplateSummary[] = templates.map((template) => ({
    id: template.id,
    name: template.name,
    // Kind is free text in the table; an unknown value falls back to a post.
    kind: (TARGET_KINDS as readonly string[]).includes(template.kind) ? (template.kind as TargetKind) : "post",
    body: template.body,
    platforms: template.platforms,
  }));
  const hashtagSetSummaries: HashtagSetSummary[] = hashtagSets.map((set) => ({
    id: set.id,
    name: set.name,
    tags: set.tags,
  }));

  return (
    <>
      <PageHeader
        title="Ideas and library"
        description="Capture ideas, then reuse your templates and hashtag sets in the composer."
      />
      <IdeasManager
        ideas={ideaSummaries}
        templates={templateSummaries}
        hashtagSets={hashtagSetSummaries}
      />
    </>
  );
}
