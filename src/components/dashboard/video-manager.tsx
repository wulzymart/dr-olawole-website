"use client";

import { useState } from "react";
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Field } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useSave } from "./settings-forms";
import { deleteVideo, saveVideo } from "@/app/dashboard/content/actions";
import { CONTENT_PILLARS, VIDEO_PLATFORMS } from "@/lib/videos";
import type { ContentPillar, Video, VideoPlatform } from "@/lib/types";

const PLATFORM_LABEL: Record<VideoPlatform, string> = {
  youtube: "YouTube",
  instagram: "Instagram",
  tiktok: "TikTok",
  linkedin: "LinkedIn",
  x: "X",
  threads: "Threads",
  facebook: "Facebook",
  other: "Other",
};

const PILLAR_LABEL: Record<ContentPillar, string> = {
  everyday: "Everyday health",
  condition: "Conditions",
  family: "Family and children",
  navigation: "Navigating care",
  profession: "Life as a doctor",
};

interface Draft {
  id?: string;
  title: string;
  description: string;
  platform: VideoPlatform;
  url: string;
  thumbnail_url: string;
  pillar: ContentPillar | "none";
  published_at: string;
  is_featured: boolean;
  is_active: boolean;
  sort_order: string;
}

/** ISO timestamp to the local value a datetime-local input expects. */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const blank = (n: number): Draft => ({
  title: "",
  description: "",
  platform: "youtube",
  url: "",
  thumbnail_url: "",
  pillar: "none",
  published_at: "",
  is_featured: false,
  is_active: true,
  sort_order: String(n),
});

const fromVideo = (v: Video): Draft => ({
  id: v.id,
  title: v.title,
  description: v.description,
  platform: v.platform,
  url: v.url,
  thumbnail_url: v.thumbnail_url ?? "",
  pillar: v.pillar ?? "none",
  published_at: toLocalInput(v.published_at),
  is_featured: v.is_featured,
  is_active: v.is_active,
  sort_order: String(v.sort_order),
});

export function VideoManager({ videos }: { videos: Video[] }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const { pending, run } = useSave();

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    run(async () => {
      const r = await saveVideo({
        ...draft,
        pillar: draft.pillar === "none" ? null : draft.pillar,
        thumbnail_url: draft.thumbnail_url || null,
        // datetime-local has no zone; the browser reads it as local time.
        published_at: draft.published_at ? new Date(draft.published_at).toISOString() : null,
        sort_order: Number(draft.sort_order || 0),
      });
      if (r.ok) setDraft(null);
      return r;
    });
  }

  return (
    <>
      <div className="mb-6 flex justify-end">
        <Button onClick={() => setDraft(blank(videos.length + 1))}>
          <Plus /> New video
        </Button>
      </div>

      {videos.length === 0 ? (
        <div className="rounded-2xl border border-dashed py-16 text-center">
          <p className="font-display text-xl font-semibold">No videos yet</p>
          <p className="mt-1 text-muted-foreground">Add a talk, a reel or an interview so visitors can watch it.</p>
        </div>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {videos.map((v) => (
            <li key={v.id} className="flex flex-col rounded-2xl border bg-card p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-display text-xl font-semibold leading-tight">{v.title}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {PLATFORM_LABEL[v.platform]}
                    {v.pillar ? ` · ${PILLAR_LABEL[v.pillar]}` : ""}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1.5">
                  {v.is_featured && <Badge>Featured</Badge>}
                  {!v.is_active && <Badge variant="muted">Hidden</Badge>}
                </div>
              </div>
              <p className="mt-3 line-clamp-2 flex-1 text-sm text-muted-foreground">{v.url}</p>
              {v.published_at && <p className="mt-2 text-xs text-muted-foreground">{v.published_at.slice(0, 10)}</p>}
              <div className="mt-4 flex gap-2">
                <Button variant="outline" size="sm" onClick={() => setDraft(fromVideo(v))}>
                  <Pencil /> Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    if (!confirm(`Delete "${v.title}"?`)) return;
                    run(() => deleteVideo(v.id));
                  }}
                >
                  <Trash2 /> Delete
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={draft !== null} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{draft?.id ? "Edit video" : "New video"}</DialogTitle>
            <DialogDescription>YouTube videos play right on the page. Other platforms open in a new tab.</DialogDescription>
          </DialogHeader>
          {draft && (
            <form onSubmit={submit} className="grid gap-5">
              <Field label="Title" htmlFor="vd-title">
                <Input id="vd-title" value={draft.title} onChange={(e) => set("title", e.target.value)} required maxLength={160} />
              </Field>
              <Field label="Description" htmlFor="vd-desc" hint="Optional. Shown under the video and used for search.">
                <Textarea id="vd-desc" rows={2} value={draft.description} onChange={(e) => set("description", e.target.value)} maxLength={600} />
              </Field>
              <div className="grid gap-5 sm:grid-cols-2">
                <Field label="Platform" htmlFor="vd-platform">
                  <Select value={draft.platform} onValueChange={(v) => set("platform", v as VideoPlatform)}>
                    <SelectTrigger id="vd-platform"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {VIDEO_PLATFORMS.map((p) => <SelectItem key={p} value={p}>{PLATFORM_LABEL[p]}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label="Topic" htmlFor="vd-pillar">
                  <Select value={draft.pillar} onValueChange={(v) => set("pillar", v as ContentPillar | "none")}>
                    <SelectTrigger id="vd-pillar"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No topic</SelectItem>
                      {CONTENT_PILLARS.map((p) => <SelectItem key={p} value={p}>{PILLAR_LABEL[p]}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              <Field label="Video link" htmlFor="vd-url" hint="Paste the full link, starting with https://">
                <Input id="vd-url" type="url" value={draft.url} onChange={(e) => set("url", e.target.value)} required maxLength={500} />
              </Field>
              <Field label="Thumbnail image URL" htmlFor="vd-thumb" hint="Optional. Needed for the video to appear in search results.">
                <Input id="vd-thumb" type="url" value={draft.thumbnail_url} onChange={(e) => set("thumbnail_url", e.target.value)} maxLength={500} />
              </Field>
              <div className="grid items-end gap-5 sm:grid-cols-2">
                <Field label="Published" htmlFor="vd-date" hint="Optional. Leave empty for an undated video.">
                  <Input id="vd-date" type="datetime-local" value={draft.published_at} onChange={(e) => set("published_at", e.target.value)} />
                </Field>
                <Field label="Order on the page (1 is first)" htmlFor="vd-order">
                  <Input id="vd-order" type="number" min={0} max={9999} value={draft.sort_order} onChange={(e) => set("sort_order", e.target.value)} />
                </Field>
              </div>
              <div className="flex flex-wrap items-center gap-6">
                <div className="flex items-center gap-3">
                  <Switch id="vd-featured" checked={draft.is_featured} onCheckedChange={(v) => set("is_featured", v)} />
                  <Label htmlFor="vd-featured">Feature on the home page</Label>
                </div>
                <div className="flex items-center gap-3">
                  <Switch id="vd-active" checked={draft.is_active} onCheckedChange={(v) => set("is_active", v)} />
                  <Label htmlFor="vd-active">Visible on the site</Label>
                </div>
              </div>
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
                <Button type="submit" disabled={pending}>
                  {pending ? <Loader2 className="animate-spin" /> : null} Save
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
