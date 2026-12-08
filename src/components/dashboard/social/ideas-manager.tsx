"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Copy, Lightbulb, Loader2, Plus, Trash2 } from "lucide-react";
import {
  createHashtagSet,
  createIdea,
  createTemplate,
  deleteHashtagSet,
  deleteTemplate,
  useIdea as sendIdeaToComposer,
} from "@/app/dashboard/social/actions";
import type { IdeaStatus } from "@/lib/social/ideas";
import { PLATFORM_LABELS } from "@/lib/social/platforms";
import { PLATFORMS, TARGET_KINDS, type Platform, type TargetKind } from "@/lib/social/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";

export interface IdeaSummary {
  id: string;
  title: string;
  notes: string;
  platforms: Platform[];
  status: IdeaStatus;
  tags: string[];
}

export interface TemplateSummary {
  id: string;
  name: string;
  kind: TargetKind;
  body: string;
  platforms: Platform[];
}

export interface HashtagSetSummary {
  id: string;
  name: string;
  tags: string[];
}

const IDEA_STATUS_LABELS: Record<IdeaStatus, string> = {
  inbox: "Inbox",
  used: "Used",
  archived: "Archived",
};

const IDEA_STATUS_VARIANTS: Record<IdeaStatus, "soft" | "success" | "muted"> = {
  inbox: "soft",
  used: "success",
  archived: "muted",
};

const KIND_LABELS: Record<TargetKind, string> = {
  post: "Post",
  story: "Story",
  reel: "Reel",
  short: "Short",
  video: "Video",
  thread: "Thread",
  carousel: "Carousel",
  document: "Document",
};

/** Comma-separated form text into clean list items, keeping order. */
function splitList(value: string): string[] {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

/** Hashtags tolerate commas, spaces or newlines, with or without a leading #. */
function splitHashtags(value: string): string[] {
  return value.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
}

async function copyText(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${label} copied`);
  } catch {
    toast.error("Could not copy. Select the text and copy it manually.");
  }
}

function PlatformPicker({
  idPrefix,
  selected,
  onToggle,
}: {
  idPrefix: string;
  selected: Platform[];
  onToggle: (platform: Platform, checked: boolean) => void;
}) {
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1 text-sm font-semibold">Platforms</legend>
      <div className="flex flex-wrap gap-2">
        {PLATFORMS.map((platform) => {
          const id = `${idPrefix}-${platform}`;
          return (
            <label
              key={platform}
              htmlFor={id}
              className="flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm"
            >
              <Checkbox
                id={id}
                checked={selected.includes(platform)}
                onCheckedChange={(checked) => onToggle(platform, checked === true)}
              />
              {PLATFORM_LABELS[platform]}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function PlatformBadges({ platforms }: { platforms: Platform[] }) {
  if (platforms.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1.5">
      {platforms.map((platform) => (
        <Badge key={platform} variant="soft">{PLATFORM_LABELS[platform]}</Badge>
      ))}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Ideas                                                              */
/* ------------------------------------------------------------------ */

function IdeasTab({ ideas }: { ideas: IdeaSummary[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [platforms, setPlatforms] = useState<Platform[]>([]);
  const [tags, setTags] = useState("");

  function togglePlatform(platform: Platform, checked: boolean) {
    setPlatforms((current) => (checked ? [...current, platform] : current.filter((item) => item !== platform)));
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    start(async () => {
      const result = await createIdea({ title, notes, platforms, tags: splitList(tags) });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setTitle("");
      setNotes("");
      setPlatforms([]);
      setTags("");
      toast.success(result.message ?? "Idea saved");
      router.refresh();
    });
  }

  function openInComposer(idea: IdeaSummary) {
    start(async () => {
      const result = await sendIdeaToComposer(idea.id);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      router.push(`/dashboard/social/new?idea=${idea.id}`);
    });
  }

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Capture an idea</CardTitle>
          <p className="text-sm text-muted-foreground">
            Write it down now. Use idea sends the title and notes straight into the composer.
          </p>
        </CardHeader>
        <CardContent>
          <form onSubmit={create} className="grid gap-5">
            <Field label="Title" htmlFor="idea-title">
              <Input
                id="idea-title"
                value={title}
                maxLength={200}
                placeholder="e.g. Three myths about childhood asthma"
                onChange={(event) => setTitle(event.target.value)}
              />
            </Field>
            <Field label="Notes" htmlFor="idea-notes" hint="Optional. The angle, a hook or the source.">
              <Textarea
                id="idea-notes"
                value={notes}
                maxLength={2000}
                rows={3}
                placeholder="What do you want to say?"
                onChange={(event) => setNotes(event.target.value)}
              />
            </Field>
            <PlatformPicker idPrefix="idea-platform" selected={platforms} onToggle={togglePlatform} />
            <Field label="Tags" htmlFor="idea-tags" hint="Comma separated, e.g. campaign, patient story.">
              <Input
                id="idea-tags"
                value={tags}
                placeholder="campaign, patient story"
                onChange={(event) => setTags(event.target.value)}
              />
            </Field>
            <div className="flex justify-end">
              <Button type="submit" disabled={pending || !title.trim()}>
                {pending ? <Loader2 className="animate-spin" /> : <Plus />} Save idea
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Your ideas</CardTitle>
          <p className="text-sm text-muted-foreground">Newest first. Used ideas stay here for reuse.</p>
        </CardHeader>
        <CardContent>
          {ideas.length === 0 ? (
            <p className="py-10 text-center text-muted-foreground">No ideas yet. Capture one above.</p>
          ) : (
            <ul className="grid gap-3">
              {ideas.map((idea) => (
                <li key={idea.id} className="grid gap-2 rounded-2xl border border-border bg-card p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold">{idea.title}</p>
                      {idea.notes && (
                        <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{idea.notes}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={IDEA_STATUS_VARIANTS[idea.status]}>{IDEA_STATUS_LABELS[idea.status]}</Badge>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => openInComposer(idea)}
                      >
                        <Lightbulb /> Use idea
                      </Button>
                    </div>
                  </div>
                  {(idea.platforms.length > 0 || idea.tags.length > 0) && (
                    <div className="flex flex-wrap gap-1.5">
                      <PlatformBadges platforms={idea.platforms} />
                      {idea.tags.map((tag) => (
                        <Badge key={tag} variant="outline">{tag}</Badge>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Templates                                                          */
/* ------------------------------------------------------------------ */

function TemplatesTab({ templates }: { templates: TemplateSummary[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<TargetKind>("post");
  const [body, setBody] = useState("");
  const [platforms, setPlatforms] = useState<Platform[]>([]);

  function togglePlatform(platform: Platform, checked: boolean) {
    setPlatforms((current) => (checked ? [...current, platform] : current.filter((item) => item !== platform)));
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    start(async () => {
      const result = await createTemplate({ name, kind, body, platforms });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setName("");
      setKind("post");
      setBody("");
      setPlatforms([]);
      toast.success(result.message ?? "Template saved");
      router.refresh();
    });
  }

  function remove(template: TemplateSummary) {
    if (!window.confirm(`Delete "${template.name}"? This cannot be undone.`)) return;
    start(async () => {
      const result = await deleteTemplate(template.id);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(result.message ?? "Template deleted");
      router.refresh();
    });
  }

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Save a template</CardTitle>
          <p className="text-sm text-muted-foreground">
            A reusable caption, thread or outline. Copy it into the composer when you need it.
          </p>
        </CardHeader>
        <CardContent>
          <form onSubmit={create} className="grid gap-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name" htmlFor="template-name">
                <Input
                  id="template-name"
                  value={name}
                  maxLength={120}
                  placeholder="e.g. Clinic announcement"
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <div className="grid gap-2">
                <Label htmlFor="template-kind">Format</Label>
                <Select value={kind} onValueChange={(value) => setKind(value as TargetKind)}>
                  <SelectTrigger id="template-kind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TARGET_KINDS.map((item) => (
                      <SelectItem key={item} value={item}>{KIND_LABELS[item]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <Field label="Body" htmlFor="template-body" hint="Plain text. Keep placeholders like [date] where they help.">
              <Textarea
                id="template-body"
                value={body}
                maxLength={5000}
                rows={4}
                placeholder="The reusable copy…"
                onChange={(event) => setBody(event.target.value)}
              />
            </Field>
            <PlatformPicker idPrefix="template-platform" selected={platforms} onToggle={togglePlatform} />
            <div className="flex justify-end">
              <Button type="submit" disabled={pending || !name.trim()}>
                {pending ? <Loader2 className="animate-spin" /> : <Plus />} Save template
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Your templates</CardTitle>
        </CardHeader>
        <CardContent>
          {templates.length === 0 ? (
            <p className="py-10 text-center text-muted-foreground">No templates yet. Save one above.</p>
          ) : (
            <ul className="grid gap-3">
              {templates.map((template) => (
                <li key={template.id} className="grid gap-2 rounded-2xl border border-border bg-card p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-semibold">{template.name}</p>
                      <Badge variant="muted">{KIND_LABELS[template.kind]}</Badge>
                      <PlatformBadges platforms={template.platforms} />
                    </div>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending || !template.body}
                        onClick={() => void copyText(template.body, "Template")}
                      >
                        <Copy /> Copy
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        disabled={pending}
                        onClick={() => remove(template)}
                      >
                        <Trash2 /> Delete
                      </Button>
                    </div>
                  </div>
                  {template.body && (
                    <p className="line-clamp-4 whitespace-pre-wrap text-sm text-muted-foreground">{template.body}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Hashtag sets                                                       */
/* ------------------------------------------------------------------ */

function HashtagSetsTab({ hashtagSets }: { hashtagSets: HashtagSetSummary[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [name, setName] = useState("");
  const [tags, setTags] = useState("");

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    start(async () => {
      const result = await createHashtagSet({ name, tags: splitHashtags(tags) });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setName("");
      setTags("");
      toast.success(result.message ?? "Hashtag set saved");
      router.refresh();
    });
  }

  function remove(set: HashtagSetSummary) {
    if (!window.confirm(`Delete "${set.name}"? This cannot be undone.`)) return;
    start(async () => {
      const result = await deleteHashtagSet(set.id);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(result.message ?? "Hashtag set deleted");
      router.refresh();
    });
  }

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Save a hashtag set</CardTitle>
          <p className="text-sm text-muted-foreground">
            Group the tags you use together. Duplicates and over-long tags are dropped on save.
          </p>
        </CardHeader>
        <CardContent>
          <form onSubmit={create} className="grid gap-5">
            <Field label="Name" htmlFor="hashtag-set-name">
              <Input
                id="hashtag-set-name"
                value={name}
                maxLength={120}
                placeholder="e.g. Asthma awareness"
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label="Tags" htmlFor="hashtag-set-tags" hint="Separate with spaces or commas. The # is optional.">
              <Input
                id="hashtag-set-tags"
                value={tags}
                placeholder="#asthma #lagos #childhealth"
                onChange={(event) => setTags(event.target.value)}
              />
            </Field>
            <div className="flex justify-end">
              <Button type="submit" disabled={pending || !name.trim() || splitHashtags(tags).length === 0}>
                {pending ? <Loader2 className="animate-spin" /> : <Plus />} Save hashtag set
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Your hashtag sets</CardTitle>
        </CardHeader>
        <CardContent>
          {hashtagSets.length === 0 ? (
            <p className="py-10 text-center text-muted-foreground">No hashtag sets yet. Save one above.</p>
          ) : (
            <ul className="grid gap-3">
              {hashtagSets.map((set) => (
                <li key={set.id} className="grid gap-2 rounded-2xl border border-border bg-card p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="font-semibold">{set.name}</p>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending || set.tags.length === 0}
                        onClick={() => void copyText(set.tags.join(" "), "Hashtag set")}
                      >
                        <Copy /> Copy
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        disabled={pending}
                        onClick={() => remove(set)}
                      >
                        <Trash2 /> Delete
                      </Button>
                    </div>
                  </div>
                  <p className="flex flex-wrap gap-1.5 text-sm text-muted-foreground">
                    {set.tags.map((tag) => (
                      <span key={tag} className="rounded-full bg-mint-100 px-2 py-0.5 font-medium text-pine-900">{tag}</span>
                    ))}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Manager                                                            */
/* ------------------------------------------------------------------ */

export function IdeasManager({
  ideas,
  templates,
  hashtagSets,
}: {
  ideas: IdeaSummary[];
  templates: TemplateSummary[];
  hashtagSets: HashtagSetSummary[];
}) {
  return (
    <Tabs defaultValue="ideas">
      <TabsList>
        <TabsTrigger value="ideas">Ideas</TabsTrigger>
        <TabsTrigger value="templates">Templates</TabsTrigger>
        <TabsTrigger value="hashtags">Hashtag sets</TabsTrigger>
      </TabsList>
      <TabsContent value="ideas">
        <IdeasTab ideas={ideas} />
      </TabsContent>
      <TabsContent value="templates">
        <TemplatesTab templates={templates} />
      </TabsContent>
      <TabsContent value="hashtags">
        <HashtagSetsTab hashtagSets={hashtagSets} />
      </TabsContent>
    </Tabs>
  );
}
