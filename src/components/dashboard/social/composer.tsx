"use client";

import { useRef, useState, useTransition, type SyntheticEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DateTime } from "luxon";
import { toast } from "sonner";
import { Check, Copy, FileText, Hash, Loader2, Plus, Sparkles, Wand2, X } from "lucide-react";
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
import { createSocialPost, cancelSocialPost, deleteSocialPost, expandSocialPost, publishSocialPostNow, updateSocialPost } from "@/app/dashboard/social/actions";
import type { TargetKeyword } from "@/lib/seo/keyword-types";
import { publishableKinds } from "@/lib/social/capabilities";
import { appendHashtags, buildTargets, insertAtCaret } from "@/lib/social/composer";
import { resolveTargetContent, validateTarget } from "@/lib/social/content";
import type { ComposerValues } from "@/lib/social/edit";
import { PLATFORM_LABELS, textLimit } from "@/lib/social/platforms";
import { PLATFORMS, type Platform, type TargetKind } from "@/lib/social/types";
import type { MediaItem } from "@/lib/media/types";
import { AiPanel, type AiPatch, type AiSlide } from "./ai-panel";
import { PlatformPreview } from "./platform-preview";

export interface ComposerAccount {
  id: string;
  platform: Platform;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
}

/** A reusable caption the composer can insert. */
export interface ComposerTemplate {
  id: string;
  name: string;
  body: string;
}

/** A saved group of hashtags the composer can append. */
export interface ComposerHashtagSet {
  id: string;
  name: string;
  tags: string[];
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
  initialBody,
  initialPlatforms,
  templates = [],
  hashtagSets = [],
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
  /** Plain text to open a new post with, e.g. an idea's title and notes. */
  initialBody?: string;
  /** Platforms whose connected accounts are selected when a new post opens. */
  initialPlatforms?: Platform[];
  /** Saved captions offered by the Insert menu. */
  templates?: ComposerTemplate[];
  /** Saved hashtag groups offered by the Insert menu. */
  hashtagSets?: ComposerHashtagSet[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();

  // A saved post's channels carry an account id. A target whose account was
  // disconnected falls back to the first account on its platform.
  const initialChannels = (initial?.channels ?? []).flatMap((channel) => {
    const account = channel.accountId
      ? accounts.find((item) => item.id === channel.accountId)
      : accounts.find((item) => item.platform === channel.platform);
    return account ? [{ channel, account }] : [];
  });
  // Channels are keyed by account id: an idea's platforms select every
  // connected account on those platforms.
  const initialPlatformAccountIds = (initialPlatforms ?? []).flatMap((platform) =>
    accounts.filter((account) => account.platform === platform).map((account) => account.id));

  const [master, setMaster] = useState(initial?.body ?? initialBody ?? "");
  const [link, setLink] = useState("");
  const [mediaIds, setMediaIds] = useState<string[]>(initial?.mediaIds ?? []);
  const [selected, setSelected] = useState<string[]>(
    [...new Set([...initialChannels.map(({ account }) => account.id), ...initialPlatformAccountIds])],
  );
  const [overrides, setOverrides] = useState<Partial<Record<string, string>>>(
    Object.fromEntries(initialChannels.map(({ channel, account }) => [account.id, channel.content])),
  );
  const [kinds, setKinds] = useState<Partial<Record<string, TargetKind>>>(
    Object.fromEntries(initialChannels.map(({ channel, account }) => [
      account.id,
      // A saved kind the adapter cannot publish (old LinkedIn document) falls
      // back to the first publishable one instead of being resubmitted.
      publishableKinds(account.platform).includes(channel.kind)
        ? channel.kind
        : publishableKinds(account.platform)[0],
    ])),
  );
  const [active, setActive] = useState<string | null>(null);
  const [scheduleAt, setScheduleAt] = useState("");
  // Evergreen repeat: a fresh draft is cloned every N days after publishing.
  const [repeat, setRepeat] = useState(initial?.recycleEveryDays != null);
  const [repeatDays, setRepeatDays] = useState(String(initial?.recycleEveryDays ?? 7));
  const [notice, setNotice] = useState<string | null>(null);
  // Hook lines proposed by the AI panel, waiting under the master caption.
  const [hookIdeas, setHookIdeas] = useState<string[]>([]);
  // Carousel outlines are planning aids, kept per account.
  const [outlines, setOutlines] = useState<Partial<Record<string, AiSlide[]>>>({});
  // One target keyword for the post, shared by every channel's AI panel.
  const [targetKeyword, setTargetKeyword] = useState<TargetKeyword | null>(null);
  // The Insert menu can stay open across several inserts; the caret remembers
  // where the last edit happened so text lands there instead of at the end.
  const [insertOpen, setInsertOpen] = useState(false);
  const caretRef = useRef<{ target: string; start: number } | null>(null);

  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const groups = PLATFORMS
    .map((platform) => ({ platform, accounts: accounts.filter((account) => account.platform === platform) }))
    .filter((group) => group.accounts.length > 0);
  const selectedMedia = media.filter((item) => mediaIds.includes(item.id));
  const mediaKinds = selectedMedia.map((item) => ({
    kind: item.type.startsWith("video/") ? "video" as const : "image" as const,
  }));
  const selectedAccounts = selected.flatMap((id) => {
    const account = accountById.get(id);
    return account ? [account] : [];
  });
  const kindFor = (account: ComposerAccount): TargetKind =>
    kinds[account.id] ?? publishableKinds(account.platform)[0];

  const handle = (account: ComposerAccount) =>
    account.username
      ? `@${account.username}`
      : account.displayName || PLATFORM_LABELS[account.platform];
  const channelLabel = (account: ComposerAccount) => `${PLATFORM_LABELS[account.platform]} - ${handle(account)}`;

  const channels = selectedAccounts.map((account) => ({
    platform: account.platform,
    accountId: account.id,
    content: overrides[account.id] ?? "",
    kind: kindFor(account),
  }));
  const activeTab = active && selected.includes(active) ? active : selected[0];
  const activeAccount = activeTab ? accountById.get(activeTab) : undefined;

  const textFor = (account: ComposerAccount) =>
    resolveTargetContent(master, { content: overrides[account.id] ?? "" });
  const issuesFor = (account: ComposerAccount) => validateTarget({
    platform: account.platform,
    kind: kindFor(account),
    text: textFor(account),
    media: mediaKinds,
  });

  function toggleChannel(accountId: string, checked: boolean) {
    if (checked) {
      setSelected((current) => (current.includes(accountId) ? current : [...current, accountId]));
      setActive(accountId);
      return;
    }
    setSelected((current) => current.filter((item) => item !== accountId));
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

  /** Applies one AI proposal to the channel it was generated for. */
  function applyAi(account: ComposerAccount, patch: AiPatch) {
    const accountId = account.id;
    const { caption, hooks, thread, slides, hashtags } = patch;
    if (caption !== undefined) {
      setOverrides((current) => ({ ...current, [accountId]: caption }));
    }
    if (thread) {
      setOverrides((current) => ({ ...current, [accountId]: thread.join("\n---\n") }));
    }
    if (hashtags) {
      setOverrides((current) => {
        // Start from the caption this channel actually shows, so tags never
        // replace the master text with nothing but hashtags.
        const base = (current[accountId]?.trim() ? current[accountId] : master).trimEnd();
        const tags = hashtags.join(" ");
        return { ...current, [accountId]: base ? `${base}\n\n${tags}` : tags };
      });
    }
    if (hooks) {
      setHookIdeas((current) => [...current, ...hooks.filter((hook) => !current.includes(hook))]);
    }
    if (slides) {
      setOutlines((current) => ({ ...current, [accountId]: slides }));
    }
  }

  function insertHook(hook: string) {
    setMaster((current) => (current.trim() ? `${current.trimEnd()}\n\n${hook}` : hook));
    setHookIdeas((current) => current.filter((item) => item !== hook));
  }

  /** Remembers where the caret was in the textarea that owns a target id. */
  function trackCaret(target: string, event: SyntheticEvent<HTMLTextAreaElement>) {
    caretRef.current = { target, start: event.currentTarget.selectionStart };
  }

  /** The caret saved for a target, when the last edit happened there. */
  function caretFor(target: string): number | null {
    const saved = caretRef.current;
    return saved?.target === target ? saved.start : null;
  }

  function insertTemplate(template: ComposerTemplate) {
    if (!template.body.trim()) {
      toast.error("This template has no text to insert.");
      return;
    }
    // Read the caret before setState: the updater runs later, after the ref is cleared.
    if (activeTab) {
      const target = activeTab;
      const caret = caretFor(target);
      setOverrides((current) => ({
        ...current,
        [target]: insertAtCaret(current[target] ?? "", template.body, caret),
      }));
    } else {
      const caret = caretFor("master");
      setMaster((current) => insertAtCaret(current, template.body, caret));
    }
    caretRef.current = null;
    setInsertOpen(false);
  }

  function insertHashtagSet(set: ComposerHashtagSet) {
    if (activeTab) {
      setOverrides((current) => {
        const own = current[activeTab] ?? "";
        // A channel with no override shows the master caption: start from that
        // text so appending tags never hides it.
        const base = own.trim() ? own : master;
        return { ...current, [activeTab]: appendHashtags(base, set.tags) };
      });
    } else {
      setMaster((current) => appendHashtags(current, set.tags));
    }
    caretRef.current = null;
    setInsertOpen(false);
  }

  function dismissOutline(accountId: string) {
    setOutlines((current) => {
      const next = { ...current };
      delete next[accountId];
      return next;
    });
  }

  async function copyOutline(accountId: string) {
    const slides = outlines[accountId];
    if (!slides?.length) return;
    const text = slides.map((slide, index) => `${index + 1}. ${slide.title}\n${slide.body}`).join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Carousel outline copied");
    } catch {
      toast.error("Could not copy the outline.");
    }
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
    const issues = selectedAccounts.flatMap((account) =>
      issuesFor(account).map((issue) => `${PLATFORM_LABELS[account.platform]}: ${issue}`));
    if (issues.length > 0) {
      toast.error(issues[0]);
      return;
    }

    // undefined leaves a stored interval alone; null turns it off on edit.
    let recycleEveryDays: number | null | undefined;
    if (repeat) {
      const days = Number(repeatDays);
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        toast.error("Choose a repeat interval between 1 and 365 days.");
        return;
      }
      recycleEveryDays = days;
    } else {
      recycleEveryDays = postId ? null : undefined;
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
      `${postId ? "Save your changes and publish" : "Publish"} now to ${selectedAccounts.map(channelLabel).join(", ")}?`,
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
          recycleEveryDays,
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
        ...(recycleEveryDays ? { recycleEveryDays } : {}),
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
      setTargetKeyword(null);
      setScheduleAt("");
      setRepeat(false);
      setRepeatDays("7");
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

  /** Turns the saved post into a draft article and opens it in the article editor. */
  function expand() {
    if (!postId) return;
    start(async () => {
      const result = await expandSocialPost(postId);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(result.message ?? "Article draft created");
      if (result.articleId) router.push(`/dashboard/articles/${result.articleId}`);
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
              onSelect={(event) => trackCaret("master", event)}
            />
          </Field>
          {hookIdeas.length > 0 && (
            <div className="grid gap-2 rounded-xl border border-border bg-mint-50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold">Hook ideas</p>
                <Button type="button" variant="ghost" size="sm" onClick={() => setHookIdeas([])}>
                  Clear all
                </Button>
              </div>
              <ul className="grid gap-2">
                {hookIdeas.map((hook) => (
                  <li key={hook} className="flex items-start gap-2 rounded-lg bg-card p-2">
                    <p className="min-w-0 flex-1 text-sm">{hook}</p>
                    <Button type="button" variant="outline" size="sm" onClick={() => insertHook(hook)}>
                      Use
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Dismiss hook"
                      onClick={() => setHookIdeas((current) => current.filter((item) => item !== hook))}
                    >
                      <X />
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">{master.length} characters</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-expanded={insertOpen}
                aria-controls="composer-insert"
                onClick={() => setInsertOpen((current) => !current)}
              >
                <Plus /> Insert
              </Button>
              <Button type="button" variant="outline" size="sm" disabled>
                <Sparkles /> Rewrite with AI
              </Button>
              <Button type="button" variant="outline" size="sm" disabled>
                <Wand2 /> Generate caption
              </Button>
              <Badge variant="muted">Later</Badge>
            </div>
          </div>
          {insertOpen && (
            <div id="composer-insert" className="grid gap-4 rounded-xl border border-border bg-mint-50 p-4">
              <p className="text-sm text-muted-foreground">
                Inserts into{" "}
                <span className="font-semibold text-foreground">
                  {activeAccount ? channelLabel(activeAccount) : "your caption"}
                </span>{" "}
                at the caret, or at the end.
              </p>
              <div className="grid gap-2">
                <p className="text-sm font-semibold">Templates</p>
                {templates.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No templates yet.{" "}
                    <Link href="/dashboard/social/ideas" className="font-semibold underline underline-offset-4">
                      Create one on the Ideas page
                    </Link>.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {templates.map((template) => (
                      <Button
                        key={template.id}
                        type="button"
                        variant="outline"
                        size="sm"
                        title={template.body}
                        onClick={() => insertTemplate(template)}
                      >
                        <FileText /> {template.name}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
              <div className="grid gap-2">
                <p className="text-sm font-semibold">Hashtag sets</p>
                {hashtagSets.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No hashtag sets yet.{" "}
                    <Link href="/dashboard/social/ideas" className="font-semibold underline underline-offset-4">
                      Create one on the Ideas page
                    </Link>.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {hashtagSets.map((set) => (
                      <Button
                        key={set.id}
                        type="button"
                        variant="outline"
                        size="sm"
                        title={set.tags.join(" ")}
                        onClick={() => insertHashtagSet(set)}
                      >
                        <Hash /> {set.name}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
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
          ) : groups.map(({ platform, accounts: platformAccounts }) => (
            <div key={platform} className="grid content-start gap-2">
              <p className="text-sm font-semibold">{PLATFORM_LABELS[platform]}</p>
              {platformAccounts.map((account) => {
                const id = `composer-channel-${account.id}`;
                return (
                  <label key={account.id} htmlFor={id} className="flex cursor-pointer items-center gap-3 rounded-xl border p-3 hover:bg-mint-50">
                    <Checkbox
                      id={id}
                      checked={selected.includes(account.id)}
                      onCheckedChange={(checked) => toggleChannel(account.id, checked === true)}
                    />
                    <span className="min-w-0">
                      <span className="block font-semibold">{channelLabel(account)}</span>
                      {account.displayName && (
                        <span className="block truncate text-xs text-muted-foreground">{account.displayName}</span>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          ))}
        </CardContent>
      </Card>

      {selected.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Per-network text</CardTitle>
            <p className="text-sm text-muted-foreground">Leave a tab empty to use your caption.</p>
          </CardHeader>
          <CardContent>
            <Tabs value={activeTab} onValueChange={(value) => setActive(value)}>
              <TabsList>
                {selectedAccounts.map((account) => (
                  <TabsTrigger key={account.id} value={account.id}>{channelLabel(account)}</TabsTrigger>
                ))}
              </TabsList>
              {selectedAccounts.map((account) => {
                const text = textFor(account);
                const limit = textLimit(account.platform);
                const issues = issuesFor(account);
                const outline = outlines[account.id] ?? [];
                return (
                  <TabsContent key={account.id} value={account.id} className="grid gap-4">
                    <AiPanel
                      platform={account.platform}
                      text={text}
                      keyword={targetKeyword}
                      onKeywordChange={setTargetKeyword}
                      onApply={(patch) => applyAi(account, patch)}
                    />
                    {outline.length > 0 && (
                      <div className="grid gap-2 rounded-xl border border-border bg-mint-50 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-sm font-semibold">Carousel outline</p>
                          <div className="flex gap-2">
                            <Button type="button" variant="outline" size="sm" onClick={() => void copyOutline(account.id)}>
                              <Copy /> Copy
                            </Button>
                            <Button type="button" variant="ghost" size="sm" onClick={() => dismissOutline(account.id)}>
                              Dismiss
                            </Button>
                          </div>
                        </div>
                        <ol className="grid gap-2">
                          {outline.map((slide, index) => (
                            <li key={`${index}-${slide.title}`} className="rounded-lg bg-card p-2 text-sm">
                              <p className="font-semibold">{index + 1}. {slide.title || "Untitled slide"}</p>
                              <p className="whitespace-pre-wrap text-muted-foreground">{slide.body}</p>
                            </li>
                          ))}
                        </ol>
                        <p className="text-xs text-muted-foreground">
                          The studio publishes carousel media, not slide text. Use this outline to plan the slides.
                        </p>
                      </div>
                    )}
                    <div className="grid gap-4 lg:grid-cols-2">
                      <div className="grid content-start gap-4">
                        <Field
                          label={`${channelLabel(account)} text`}
                          htmlFor={`composer-override-${account.id}`}
                          hint="Optional override for this account."
                        >
                          <Textarea
                            id={`composer-override-${account.id}`}
                            aria-describedby={`composer-override-${account.id}-hint`}
                            value={overrides[account.id] ?? ""}
                            rows={5}
                            placeholder="Use your caption"
                            onChange={(event) => setOverrides((current) => ({ ...current, [account.id]: event.target.value }))}
                            onSelect={(event) => trackCaret(account.id, event)}
                          />
                        </Field>
                        <div className="grid gap-2 sm:grid-cols-2 sm:items-end">
                          <div className="grid gap-2">
                            <Label htmlFor={`composer-kind-${account.id}`}>Format</Label>
                            <Select
                              value={kindFor(account)}
                              onValueChange={(value) => setKinds((current) => ({ ...current, [account.id]: value as TargetKind }))}
                            >
                              <SelectTrigger id={`composer-kind-${account.id}`}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {publishableKinds(account.platform).map((kind) => (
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
                        platform={account.platform}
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
          <div className="grid max-w-xs gap-2">
            <label htmlFor="composer-repeat" className="flex cursor-pointer items-center gap-3 rounded-xl border p-3 hover:bg-mint-50">
              <Checkbox
                id="composer-repeat"
                checked={repeat}
                onCheckedChange={(checked) => setRepeat(checked === true)}
              />
              <span className="font-semibold">Repeat every N days</span>
            </label>
            {repeat && (
              <>
                <Label htmlFor="composer-repeat-days">Days between repeats</Label>
                <Input
                  id="composer-repeat-days"
                  type="number"
                  min={1}
                  max={365}
                  value={repeatDays}
                  onChange={(event) => setRepeatDays(event.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  After it publishes, a fresh draft is cloned every N days.
                </p>
              </>
            )}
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
                <Button type="button" variant="outline" disabled={pending} onClick={expand}>
                  <FileText /> Expand into article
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
