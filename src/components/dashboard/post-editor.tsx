"use client";

import { useCallback, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import { toast } from "sonner";
import { ImagePlus, Images, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/components/ui/field";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { KeywordResearch } from "@/components/dashboard/keyword-research";
import { SeoAssistant } from "@/components/dashboard/seo-assistant";
import type { TargetKeyword } from "@/lib/seo/keyword-types";
import { MediaPicker } from "@/components/dashboard/media-library";
import { AiSuggestionControl } from "@/components/editor/ai-suggestion-control";
import { RichEditor, type EditorValue } from "@/components/editor/rich-editor";
import { deletePost, savePost } from "@/app/dashboard/actions";
import { captureSuggestionTarget, editorialFieldLimits, type EditorialField } from "@/lib/editorial/ai-suggestion";
import { isArticleImageUrl } from "@/lib/article-urls";
import { IMAGE_TYPES, type MediaItem } from "@/lib/media/types";
import { uploadEditorialMedia } from "@/lib/upload";
import type { Post } from "@/lib/types";

export function PostEditor({ post, categories }: { post?: Post; categories: string[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [id, setId] = useState(post?.id);
  const [title, setTitle] = useState(post?.title ?? "");
  const [slug, setSlug] = useState(post?.slug ?? "");
  const [excerpt, setExcerpt] = useState(post?.excerpt ?? "");
  const [cover, setCover] = useState(post?.cover_url ?? "");
  const [coverMediaId, setCoverMediaId] = useState(post?.cover_media_id ?? null);
  const [coverAlt, setCoverAlt] = useState(post?.cover_alt ?? "");
  const [category, setCategory] = useState(post?.category ?? "");
  const [tags, setTags] = useState((post?.tags ?? []).join(", "));
  const [targetKeyword, setTargetKeyword] = useState<TargetKeyword | null>(null);
  const [seoTitle, setSeoTitle] = useState(post?.seo_title ?? "");
  const [seoDesc, setSeoDesc] = useState(post?.seo_description ?? "");
  const [ogTitle, setOgTitle] = useState(post?.og_title ?? "");
  const [ogDesc, setOgDesc] = useState(post?.og_description ?? "");
  const [ogImage, setOgImage] = useState(post?.og_image_url ?? "");
  const [uploading, setUploading] = useState(false);
  const coverUpload = useRef<{ finish: () => void }>(null);
  const pendingMedia = useRef(new Set<symbol>());
  const [waitingForMedia, setWaitingForMedia] = useState(false);
  const beginMediaInsertion = useCallback(() => {
    const intent = Symbol();
    pendingMedia.current.add(intent);
    setWaitingForMedia(true);
    return () => {
      if (pendingMedia.current.delete(intent)) setWaitingForMedia(pendingMedia.current.size > 0);
    };
  }, []);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const body = useRef<EditorValue>({ html: post?.content_html ?? "", json: post?.content_json ?? null });
  const status = post?.status ?? "draft";
  const editorialRevision = useRef(0);
  const editorialSessionId = useRef<string>(null);
  const getEditorialRevision = () => editorialRevision.current;
  const aiContext = { title, excerpt, targetKeyword };

  function getEditorialSessionId() {
    return editorialSessionId.current ??= crypto.randomUUID();
  }

  function updateEditorialValue<T>(setValue: (value: T) => void, value: T) {
    editorialRevision.current++;
    setValue(value);
  }

  function suggest(field: EditorialField, label: string, text: string, setValue: (value: string) => void) {
    return (
      <AiSuggestionControl
        label={label}
        invalidMessage="Enter article text, a title or a summary first."
        staleMessage="The article fields or target keyword changed. Request a new suggestion."
        getTarget={() => text.trim() || title.trim() || excerpt.trim() ? captureSuggestionTarget(
          { ...aiContext, editorSessionId: getEditorialSessionId(), field, text },
          getEditorialRevision,
          (value) => updateEditorialValue(setValue, value),
        ) : null}
      />
    );
  }

  function save(next: "draft" | "published") {
    if (pendingMedia.current.size > 0) return;
    start(async () => {
      const r = await savePost({
        id,
        title,
        slug: slug || undefined,
        excerpt,
        cover_url: cover || null,
        cover_alt: coverAlt || null,
        cover_media_id: coverMediaId,
        content_html: body.current.json == null ? body.current.html : undefined,
        content_json: body.current.json,
        category: category || null,
        tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
        seo_title: seoTitle || null,
        seo_description: seoDesc || null,
        og_title: ogTitle || null,
        og_description: ogDesc || null,
        og_image_url: ogImage || null,
        status: next,
      });
      if (!r.ok) return void toast.error(r.error);
      toast.success(r.message ?? "Saved");
      if (r.id && r.id !== id) {
        setId(r.id);
        router.replace(`/dashboard/articles/${r.id}`);
      } else router.refresh();
      if (r.slug) setSlug(r.slug);
    });
  }

  function setCoverFromMedia(item: MediaItem, useLibraryAlt = true) {
    setCover(item.url);
    setCoverMediaId(item.id);
    if (useLibraryAlt) setCoverAlt(item.alt);
  }

  function cancelCoverInsertion() {
    coverUpload.current?.finish();
    coverUpload.current = null;
    setUploading(false);
  }

  async function onCover(file: File | undefined) {
    if (!file) return;
    const intent = { finish: beginMediaInsertion() };
    coverUpload.current?.finish();
    coverUpload.current = intent;
    setUploading(true);
    try {
      const item = await uploadEditorialMedia(file, { alt: coverAlt, kind: "image" });
      if (coverUpload.current !== intent) toast.success("Saved to the media library");
      else setCoverFromMedia(item, false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
    } finally {
      if (coverUpload.current === intent) cancelCoverInsertion();
    }
  }

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_20rem]">
      <div className="grid content-start gap-5">
        <label className="sr-only" htmlFor="title">Title</label>
        <input
          id="title"
          value={title}
          onChange={(e) => updateEditorialValue(setTitle, e.target.value)}
          placeholder="Article title"
          maxLength={editorialFieldLimits.title}
          className="w-full border-0 border-b bg-transparent pb-3 font-display text-4xl font-semibold leading-tight outline-none placeholder:text-pine-900/30 focus-visible:border-pine-900"
        />
        {suggest("title", "Suggest title", title, setTitle)}
        <RichEditor
          initialHtml={post?.content_html ?? ""}
          initialJson={post?.content_json}
          onChange={(v) => (body.current = v)}
          onMediaInsertionStart={beginMediaInsertion}
          placeholder="Write your article. Use the toolbar to add headings, images and videos."
          folder="articles"
          editorialAi={{ ...aiContext, getRevision: getEditorialRevision, getSessionId: getEditorialSessionId }}
        />
      </div>

      <aside className="grid content-start gap-6" aria-label="Article settings">
        <div className="grid gap-3 rounded-2xl border bg-card p-5">
          <p className="text-sm font-semibold text-muted-foreground">{status === "published" ? "Published" : "Draft"}</p>
          <Button disabled={pending || waitingForMedia} onClick={() => save("published")}>
            {pending ? <Loader2 className="animate-spin" /> : null} {status === "published" ? "Update article" : "Publish"}
          </Button>
          <Button variant="outline" disabled={pending || waitingForMedia} onClick={() => save("draft")}>
            {status === "published" ? "Unpublish and save as draft" : "Save draft"}
          </Button>
          {waitingForMedia && <p role="status" className="text-sm text-muted-foreground">Wait for the selected media to finish uploading.</p>}
          {id && (
            <Link href={`/dashboard/articles/${id}/preview`} prefetch={false} className="text-center text-sm font-semibold text-coral-700 underline underline-offset-4">
              Preview saved article
            </Link>
          )}
          {post && status === "published" && (
            <Link href={`/articles/${post.slug}`} target="_blank" className="text-center text-sm font-semibold text-coral-700 underline underline-offset-4">
              View on the site
            </Link>
          )}
          {id && (
            <Button
              variant="ghost"
              className="text-destructive"
              disabled={pending}
              onClick={() => {
                if (!confirm("Delete this article for good?")) return;
                start(async () => {
                  const r = await deletePost(id);
                  if (r.ok) router.push("/dashboard/articles");
                  else toast.error(r.error);
                });
              }}
            >
              <Trash2 /> Delete article
            </Button>
          )}
        </div>

        <div className="grid gap-3 rounded-2xl border bg-card p-5">
          <p className="font-semibold">Cover image</p>
          {isArticleImageUrl(cover) ? (
            <div className="relative aspect-[16/10] overflow-hidden rounded-xl bg-mint-100">
              <Image src={cover} alt="" fill sizes="320px" className="object-cover" unoptimized />
            </div>
          ) : null}
          <label className="inline-flex h-11 cursor-pointer items-center justify-center gap-2 rounded-full border px-4 text-sm font-semibold hover:bg-mint-50">
            {uploading ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />}
            {cover || uploading ? "Replace image" : "Upload image"}
            <input type="file" accept={IMAGE_TYPES.join(",")} className="sr-only" onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              void onCover(file);
            }} />
          </label>
          <Dialog open={coverPickerOpen} onOpenChange={setCoverPickerOpen}>
            <DialogTrigger asChild>
              <Button type="button" variant="outline"><Images /> Choose from media library</Button>
            </DialogTrigger>
            <DialogContent className="max-w-3xl">
              <DialogHeader>
                <DialogTitle>Choose a cover image</DialogTitle>
                <DialogDescription>Search your media library and select an image for this article.</DialogDescription>
              </DialogHeader>
              <MediaPicker onSelect={(item) => {
                cancelCoverInsertion();
                setCoverFromMedia(item);
                setCoverPickerOpen(false);
              }} />
            </DialogContent>
          </Dialog>
          <Field label="Or paste an image link" htmlFor="cover-url">
            <Input id="cover-url" value={cover} onChange={(e) => {
              cancelCoverInsertion();
              setCoverMediaId(null);
              setCover(e.target.value);
            }} placeholder="https://" inputMode="url" />
          </Field>
          <Field label="Describe the image" htmlFor="cover-alt" hint="For screen readers and search.">
            <Input id="cover-alt" value={coverAlt} onChange={(e) => setCoverAlt(e.target.value)} maxLength={200} />
          </Field>
        </div>

        <div className="grid gap-4 rounded-2xl border bg-card p-5">
          <Field label="Summary" htmlFor="excerpt" hint="Shown on article cards and in search results.">
            <Textarea id="excerpt" rows={3} value={excerpt} onChange={(e) => updateEditorialValue(setExcerpt, e.target.value)} maxLength={editorialFieldLimits.excerpt} />
            {suggest("excerpt", "Suggest summary", excerpt, setExcerpt)}
          </Field>
          <Field label="Category" htmlFor="category">
            <Input id="category" list="cats" value={category} onChange={(e) => setCategory(e.target.value)} maxLength={60} />
            <datalist id="cats">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          </Field>
          <Field label="Tags" htmlFor="tags" hint="Separate with commas.">
            <Input id="tags" value={tags} onChange={(e) => setTags(e.target.value)} />
          </Field>
        </div>

        <KeywordResearch selected={targetKeyword} onSelect={(keyword) => updateEditorialValue(setTargetKeyword, keyword)} />

        <details className="rounded-2xl border bg-card p-5">
          <summary className="cursor-pointer font-semibold">Search and sharing</summary>
          <div className="mt-4 grid gap-4">
            <Field label="Web address ending" htmlFor="slug" hint={id ? "This address stays fixed after the first save." : "Leave empty to build it from the title."}>
              <Input id="slug" value={slug} readOnly={!!id} onChange={(e) => setSlug(e.target.value)} maxLength={90} />
            </Field>
            <Field label="Search title" htmlFor="seo-t">
              <Input id="seo-t" value={seoTitle} onChange={(e) => updateEditorialValue(setSeoTitle, e.target.value)} maxLength={editorialFieldLimits.seoTitle} />
              {suggest("seoTitle", "Suggest search title", seoTitle, setSeoTitle)}
            </Field>
            <Field label="Search description" htmlFor="seo-d">
              <Textarea id="seo-d" rows={3} value={seoDesc} onChange={(e) => updateEditorialValue(setSeoDesc, e.target.value)} maxLength={editorialFieldLimits.seoDescription} />
              {suggest("seoDescription", "Suggest search description", seoDesc, setSeoDesc)}
            </Field>
            <SeoAssistant
              title={title}
              getBody={() => body.current}
              canEditSlug={!id}
              onApply={(fields) => {
                if (fields.seoTitle !== undefined) updateEditorialValue(setSeoTitle, fields.seoTitle);
                if (fields.seoDescription !== undefined) updateEditorialValue(setSeoDesc, fields.seoDescription);
                if (fields.slug !== undefined) setSlug(fields.slug);
              }}
            />
            <Field label="Social title" htmlFor="og-t" hint="Defaults to the search title or article title.">
              <Input id="og-t" value={ogTitle} onChange={(e) => updateEditorialValue(setOgTitle, e.target.value)} maxLength={editorialFieldLimits.socialTitle} />
              {suggest("socialTitle", "Suggest social title", ogTitle, setOgTitle)}
            </Field>
            <Field label="Social description" htmlFor="og-d" hint="Defaults to the search description or summary.">
              <Textarea id="og-d" rows={3} value={ogDesc} onChange={(e) => updateEditorialValue(setOgDesc, e.target.value)} maxLength={editorialFieldLimits.socialDescription} />
              {suggest("socialDescription", "Suggest social description", ogDesc, setOgDesc)}
            </Field>
            <Field label="Social image URL" htmlFor="og-image" hint="Defaults to the cover image.">
              <Input id="og-image" value={ogImage} onChange={(e) => setOgImage(e.target.value)} placeholder="https://" inputMode="url" maxLength={600} />
            </Field>
          </div>
        </details>
      </aside>
    </div>
  );
}
