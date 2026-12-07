"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DateTime } from "luxon";
import { toast } from "sonner";
import { Check, Loader2, Sparkles, Wand2 } from "lucide-react";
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
import { createSocialPost, cancelSocialPost, deleteSocialPost, publishSocialPostNow, updateSocialPost } from "@/app/dashboard/social/actions";
import { buildTargets } from "@/lib/social/composer";
import { resolveTargetContent, validateTarget } from "@/lib/social/content";
import type { ComposerValues } from "@/lib/social/edit";
import { PLATFORM_LABELS, PLATFORM_LIMITS, textLimit } from "@/lib/social/platforms";
import { PLATFORMS, type Platform, type TargetKind } from "@/lib/social/types";
import type { MediaItem } from "@/lib/media/types";
import { PlatformPreview } from "./platform-preview";

export interface ComposerAccount {
  id: string;
  platform: Platform;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
}

type Mode = "draft" | "schedule" | "queue" | "now";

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

const MAX_MEDIA = 35;

function isUrl(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

function MediaThumb({ item }: { item: MediaItem }) {
  if (item.type.startsWith("video/")) {
    return <video src={item.url} preload="metadata" muted playsInline aria-hidden className="aspect-video w-full object-cover" />;
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={item.url} alt={item.alt} className="aspect-video w-full object-cover" />;
}

export function Composer({
  accounts,
  media,
  timezone,
  initial,
  postId,
  locked = false,
}: {
  accounts: ComposerAccount[];
  media: MediaItem[];
  timezone: string;
  /** Saved post values, when editing instead of creating. */
  initial?: ComposerValues;
  /** The post being edited. Present means save/update instead of create. */
  postId?: string;
  /** A target already published or publishing: the post is read-only. */
  locked?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [master, setMaster] = useState(initial?.body ?? "");
  const [link, setLink] = useState("");
  const [mediaIds, setMediaIds] = useState<string[]>(initial?.mediaIds ?? []);
  const [selected, setSelected] = useState<Platform[]>(
    [...new Set((initial?.channels ?? []).map((channel) => channel.platform))],
  );
  const [overrides, setOverrides] = useState<Partial<Record<Platform, string>>>(
    Object.fromEntries((initial?.channels ?? []).map((channel) => [channel.platform, channel.content])),
  );
  const [kinds, setKinds] = useState<Partial<Record<Platform, TargetKind>>>(
    Object.fromEntries((initial?.channels ?? []).map((channel) => [channel.platform, channel.kind])),
  );
  const [active, setActive] = useState<Platform | null>(null);
  const [scheduleAt, setScheduleAt] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const groups = PLATFORMS
    .map((platform) => ({ platform, accounts: accounts.filter((account) => account.platform === platform) }))
    .filter((group) => group.accounts.length > 0);
  const selectedMedia = media.filter((item) => mediaIds.includes(item.id));
  const mediaKinds = selectedMedia.map((item) => ({
    kind: item.type.startsWith("video/") ? "video" as const : "image" as const,
  }));
  const kindFor = (platform: Platform): TargetKind => kinds[platform] ?? PLATFORM_LIMITS[platform].kinds[0];
  const channels = selected.map((platform) => ({
    platform,
    content: overrides[platform] ?? "",
    kind: kindFor(platform),
  }));
  const activeTab = active && selected.includes(active) ? active : selected[0];

  const textFor = (platform: Platform) => resolveTargetContent(master, { content: overrides[platform] ?? "" });
  const issuesFor = (platform: Platform) => validateTarget({
    platform,
    kind: kindFor(platform),
    text: textFor(platform),
    media: mediaKinds,
  });

  function toggleChannel(platform: Platform, checked: boolean) {
    if (checked) {
      setSelected((current) => (current.includes(platform) ? current : [...current, platform]));
      setActive(platform);
      return;
    }
    setSelected((current) => current.filter((item) => item !== platform));
  }

  function toggleMedia(id: string) {
    if (mediaIds.includes(id)) {
      setMediaIds(mediaIds.filter((item) => item !== id));
      return;
    }
    if (mediaIds.length >= MAX_MEDIA) {
      toast.error(`A post can carry at most ${MAX_MEDIA} media files.`);
      return;
    }
    setMediaIds([...mediaIds, id]);
  }

  function submit(mode: Mode) {
    setNotice(null);
    if (selected.length === 0) {
      toast.error("Choose at least one network.");
      return;
    }
    const targets = buildTargets(channels, master, mediaIds);
    if (targets.length === 0) {
      toast.error("Write a caption or add media first.");
      return;
    }
    const linkValue = link.trim();
    if (linkValue && !isUrl(linkValue)) {
      toast.error("Enter a valid link, or leave the field empty.");
      return;
    }
    const issues = selected.flatMap((platform) =>
      issuesFor(platform).map((issue) => `${PLATFORM_LABELS[platform]}: ${issue}`));
    if (issues.length > 0) {
      toast.error(issues[0]);
      return;
    }

    let scheduledAt: string | null = null;
    if (mode === "schedule") {
      const when = DateTime.fromISO(scheduleAt, { zone: timezone });
      if (!scheduleAt || !when.isValid) {
        toast.error("Choose a date and time to schedule this post.");
        return;
      }
      scheduledAt = when.toUTC().toISO({ suppressMilliseconds: true });
    }
    if (mode === "now" && !window.confirm(
      `${postId ? "Save your changes and publish" : "Publish"} now to ${selected.map((platform) => PLATFORM_LABELS[platform]).join(", ")}?`,
    )) {
      return;
    }

    if (postId) {
      start(async () => {
        const patch = {
          id: postId,
          body: master,
          targets,
          // Only send what changed: the patch keeps untouched stored fields.
          ...(linkValue ? { linkUrl: linkValue } : {}),
          ...(scheduledAt ? { scheduledAt } : {}),
        };
        // Publish now must never discard the form: save it first, then publish.
        const saved = await updateSocialPost(patch);
        if (!saved.ok) {
          toast.error(saved.error);
          return;
        }
        if (mode === "now") {
          const result = await publishSocialPostNow(postId);
          if (!result.ok) {
            toast.error(result.error);
            return;
          }
          setNotice(result.message ?? "Publishing now");
          return;
        }
        setNotice(saved.message ?? "Post updated");
      });
      return;
    }

    start(async () => {
      const result = await createSocialPost({
        mode,
        title: "",
        body: master,
        linkUrl: linkValue || null,
        scheduledAt,
        tags: [],
        targets,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setNotice(result.message ?? "Saved");
      setMaster("");
      setLink("");
      setMediaIds([]);
      setSelected([]);
      setOverrides({});
      setKinds({});
      setScheduleAt("");
    });
  }

  function cancel() {
    if (!postId) return;
    if (!window.confirm("Cancel this post? Targets that have not started publishing will not go out.")) return;
    start(async () => {
      const result = await cancelSocialPost(postId);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setNotice(result.message ?? "Post cancelled");
    });
  }

  function remove() {
    if (!postId) return;
    if (!window.confirm("Delete this post? Its targets and media links are removed. This cannot be undone.")) return;
    start(async () => {
      const result = await deleteSocialPost(postId);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(result.message ?? "Post deleted");
      router.push("/dashboard/social");
    });
  }

  if (locked) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>This post can no longer be edited</CardTitle>
          <p className="text-sm text-muted-foreground">
            At least one network has already published or is publishing right now, so editing or
            deleting this post could lose or duplicate a publish. Cancel is the only destructive
            action left: it stops the targets that have not gone out and keeps the published history.
          </p>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {notice && (
            <p role="status" className="w-full rounded-xl bg-mint-100 px-4 py-3 text-sm font-medium text-pine-900">
              {notice}.{" "}
              <Link href="/dashboard/social" className="underline underline-offset-4">Open the calendar</Link>
            </p>
          )}
          <Button type="button" variant="destructive" disabled={pending} onClick={cancel}>
            Cancel post
          </Button>
          <Button asChild variant="outline">
            <Link href="/dashboard/social">Back to calendar</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="grid gap-6">
      {notice && (
        <p role="status" className="rounded-xl bg-mint-100 px-4 py-3 text-sm font-medium text-pine-900">
          {notice}.{" "}
          <Link href="/dashboard/social" className="underline underline-offset-4">Open the calendar</Link>
        </p>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Your post</CardTitle>
          <p className="text-sm text-muted-foreground">
            Write once. Every network uses this caption unless you override it.
          </p>
        </CardHeader>
        <CardContent className="grid gap-4">
          <Field label="Caption" htmlFor="composer-master">
            <Textarea
              id="composer-master"
              value={master}
              maxLength={63_206}
              rows={6}
              placeholder="What do you want to say?"
              onChange={(event) => setMaster(event.target.value)}
            />
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">{master.length} characters</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" disabled>
                <Sparkles /> Rewrite with AI
              </Button>
              <Button type="button" variant="outline" size="sm" disabled>
                <Wand2 /> Generate caption
              </Button>
              <Badge variant="muted">Later</Badge>
            </div>
          </div>
          <Field label="Link" htmlFor="composer-link" hint="Optional. Added to networks that support a link.">
            <Input
              id="composer-link"
              type="url"
              aria-describedby="composer-link-hint"
              value={link}
              maxLength={2_048}
              placeholder="https://…"
              onChange={(event) => setLink(event.target.value)}
            />
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Media</CardTitle>
          <p className="text-sm text-muted-foreground">
            Shared by every selected network. The newest files are shown;{" "}
            <Link href="/dashboard/media" className="font-semibold underline underline-offset-4">open the media library</Link>{" "}
            to add more.
          </p>
        </CardHeader>
        <CardContent className="grid gap-4">
          {media.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No media files yet.</p>
          ) : (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {media.map((item) => {
                const chosen = mediaIds.includes(item.id);
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      aria-pressed={chosen}
                      aria-label={`${chosen ? "Remove" : "Add"} ${item.name}`}
                      onClick={() => toggleMedia(item.id)}
                      className={`w-full cursor-pointer overflow-hidden rounded-xl border bg-card text-left transition-shadow ${
                        chosen ? "border-pine-900 ring-2 ring-pine-900" : "hover:border-pine-900/40"
                      }`}
                    >
                      <span className="relative block overflow-hidden bg-mint-100">
                        <MediaThumb item={item} />
                        {chosen && (
                          <span className="absolute right-2 top-2 grid size-6 place-items-center rounded-full bg-pine-900 text-cream">
                            <Check className="size-4" />
                          </span>
                        )}
                      </span>
                      <span className="block truncate p-2 text-xs font-semibold">{item.name}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {mediaIds.length > 0 && (
            <div className="flex items-center gap-3 text-sm text-muted-foreground">
              <span>{mediaIds.length} selected</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => setMediaIds([])}>Clear</Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Networks</CardTitle>
          <p className="text-sm text-muted-foreground">Pick where this post goes.</p>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          {groups.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Connect a network first on the{" "}
              <Link href="/dashboard/social/accounts" className="font-semibold underline underline-offset-4">accounts page</Link>.
            </p>
          ) : groups.map(({ platform, accounts: platformAccounts }) => {
            const id = `composer-channel-${platform}`;
            return (
              <label key={platform} htmlFor={id} className="flex cursor-pointer items-center gap-3 rounded-xl border p-3 hover:bg-mint-50">
                <Checkbox
                  id={id}
                  checked={selected.includes(platform)}
                  onCheckedChange={(checked) => toggleChannel(platform, checked === true)}
                />
                <span className="min-w-0">
                  <span className="block font-semibold">{PLATFORM_LABELS[platform]}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {platformAccounts.map((account) => account.displayName || (account.username ? `@${account.username}` : PLATFORM_LABELS[platform])).join(", ")}
                  </span>
                </span>
              </label>
            );
          })}
        </CardContent>
      </Card>

      {selected.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Per-network text</CardTitle>
            <p className="text-sm text-muted-foreground">Leave a tab empty to use your caption.</p>
          </CardHeader>
          <CardContent>
            <Tabs value={activeTab} onValueChange={(value) => setActive(value as Platform)}>
              <TabsList>
                {selected.map((platform) => (
                  <TabsTrigger key={platform} value={platform}>{PLATFORM_LABELS[platform]}</TabsTrigger>
                ))}
              </TabsList>
              {selected.map((platform) => {
                const text = textFor(platform);
                const limit = textLimit(platform);
                const issues = issuesFor(platform);
                const account = groups.find((group) => group.platform === platform)?.accounts[0] ?? null;
                return (
                  <TabsContent key={platform} value={platform}>
                    <div className="grid gap-4 lg:grid-cols-2">
                      <div className="grid content-start gap-4">
                        <Field
                          label={`${PLATFORM_LABELS[platform]} text`}
                          htmlFor={`composer-override-${platform}`}
                          hint="Optional override for this network."
                        >
                          <Textarea
                            id={`composer-override-${platform}`}
                            aria-describedby={`composer-override-${platform}-hint`}
                            value={overrides[platform] ?? ""}
                            rows={5}
                            placeholder="Use your caption"
                            onChange={(event) => setOverrides((current) => ({ ...current, [platform]: event.target.value }))}
                          />
                        </Field>
                        <div className="grid gap-2 sm:grid-cols-2 sm:items-end">
                          <div className="grid gap-2">
                            <Label htmlFor={`composer-kind-${platform}`}>Format</Label>
                            <Select
                              value={kindFor(platform)}
                              onValueChange={(value) => setKinds((current) => ({ ...current, [platform]: value as TargetKind }))}
                            >
                              <SelectTrigger id={`composer-kind-${platform}`}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {PLATFORM_LIMITS[platform].kinds.map((kind) => (
                                  <SelectItem key={kind} value={kind}>{KIND_LABELS[kind]}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <p
                            aria-live="polite"
                            className={`text-sm ${text.length > limit ? "font-semibold text-destructive" : "text-muted-foreground"}`}
                          >
                            {text.length} / {limit} characters
                          </p>
                        </div>
                        {issues.length > 0 && (
                          <ul role="alert" className="grid gap-1 rounded-xl bg-red-50 p-3 text-sm text-red-900">
                            {issues.map((issue) => <li key={issue}>{issue}</li>)}
                          </ul>
                        )}
                      </div>
                      <PlatformPreview
                        platform={platform}
                        account={account}
                        text={text}
                        media={selectedMedia}
                      />
                    </div>
                  </TabsContent>
                );
              })}
            </Tabs>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Send it</CardTitle>
          <p className="text-sm text-muted-foreground">Times use {timezone.replace("_", " ")}.</p>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="grid max-w-xs gap-2">
            <Label htmlFor="composer-schedule">Schedule for</Label>
            <Input
              id="composer-schedule"
              type="datetime-local"
              value={scheduleAt}
              onChange={(event) => setScheduleAt(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {postId ? (
              <>
                <Button type="button" variant="outline" disabled={pending} onClick={() => submit("draft")}>
                  Save changes
                </Button>
                <Button type="button" variant="secondary" disabled={pending} onClick={() => submit("schedule")}>
                  Schedule
                </Button>
                <Button type="button" variant="coral" disabled={pending} onClick={() => submit("now")}>
                  Publish now
                </Button>
                <Button type="button" variant="destructive" disabled={pending} onClick={cancel}>
                  Cancel post
                </Button>
                <Button type="button" variant="destructive" disabled={pending} onClick={remove}>
                  Delete post
                </Button>
              </>
            ) : (
              <>
                <Button type="button" variant="outline" disabled={pending} onClick={() => submit("draft")}>
                  Save draft
                </Button>
                <Button type="button" variant="secondary" disabled={pending} onClick={() => submit("schedule")}>
                  Schedule
                </Button>
                <Button type="button" variant="secondary" disabled={pending} onClick={() => submit("queue")}>
                  Add to queue
                </Button>
                <Button type="button" variant="coral" disabled={pending} onClick={() => submit("now")}>
                  Publish now
                </Button>
              </>
            )}
          </div>
          {pending && (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Sending…
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
