"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Extension } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import Placeholder from "@tiptap/extension-placeholder";
import CharacterCount from "@tiptap/extension-character-count";
import {
  AlignCenter, AlignLeft, AlignRight, Bold, Heading2, Heading3, ImagePlus, Italic, Link2, List, ListOrdered,
  Loader2, Minus, Quote, Redo2, Underline as UnderlineIcon, Undo2, Video, Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { MediaPicker } from "@/components/dashboard/media-library";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { captureSuggestionTarget, type EditorialAiContext } from "@/lib/editorial/ai-suggestion";
import { AiSuggestionControl } from "./ai-suggestion-control";
import { applyBodySuggestion, bodySelectionVersion, captureBodySelection, editorialSelectionPlugin, isBodySelectionCurrent } from "./ai-selection";
import { articleExtensions } from "./article-extensions";
import { isArticleLinkUrl } from "@/lib/article-urls";
import { toEmbedUrl } from "@/lib/embed";
import { IMAGE_TYPES, VIDEO_TYPES, type MediaItem } from "@/lib/media/types";
import { uploadEditorialMedia } from "@/lib/upload";
import { cn } from "@/lib/utils";

export interface EditorValue {
  html: string;
  json: unknown;
}

type EditorialAi = EditorialAiContext & { getRevision: () => number; getSessionId: () => string };

interface Props {
  initialHtml?: string;
  initialJson?: unknown;
  onChange: (v: EditorValue) => void;
  onMediaInsertionStart?: () => () => void;
  placeholder?: string;
  className?: string;
  minHeight?: string;
  folder?: string;
  editorialAi?: EditorialAi;
}

type Panel = null | "image" | "video" | "link";
type InsertMedia = (item: MediaItem) => boolean;
type EditorUpload = (file: File, alt: string, insert: InsertMedia, signal: AbortSignal) => Promise<void>;

function insertMedia(editor: Editor, item: MediaItem): boolean {
  if (item.type.startsWith("video/")) {
    return editor.chain().focus().setVideoEmbed({ src: item.url, kind: "video" }).run();
  }
  return editor.chain().focus().setImage({ src: item.url, alt: item.alt }).run();
}

const EditorialSelectionTracking = Extension.create({
  name: "editorialSelectionTracking",
  addProseMirrorPlugins: () => [editorialSelectionPlugin],
});

export function RichEditor({ initialHtml = "", initialJson, onChange, onMediaInsertionStart, placeholder = "Start writing…", className, minHeight = "22rem", folder = "articles", editorialAi }: Props) {
  const [panel, setPanel] = useState<Panel>(null);
  const imageTrigger = useRef<HTMLButtonElement>(null);

  const editor = useEditor({
    immediatelyRender: false, // avoids a server/client mismatch in Next.js
    extensions: [
      ...articleExtensions(),
      Placeholder.configure({ placeholder }),
      CharacterCount,
      ...(editorialAi ? [EditorialSelectionTracking] : []),
    ],
    content: (initialJson as object | null) ?? initialHtml,
    editorProps: {
      attributes: { class: "tiptap rich", style: `min-height:${minHeight}` },
      handlePaste: (view, event) => {
        const file = Array.from(event.clipboardData?.files ?? []).find((f) => f.type.startsWith("image/"));
        if (file) {
          event.preventDefault();
          insertUpload(file);
          return true;
        }
        return false;
      },
      handleDrop: (view, event) => {
        const file = Array.from((event as DragEvent).dataTransfer?.files ?? []).find((f) => /^(image|video)\//.test(f.type));
        if (file) {
          event.preventDefault();
          insertUpload(file);
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor }) => {
      // ProseMirror's attribute objects need plain prototypes for React server actions.
      const json: unknown = JSON.parse(JSON.stringify(editor.getJSON()));
      onChange({ html: editor.getHTML(), json });
    },
  });

  const insertUpload = useCallback(
    async (file: File, alt = "", insert?: InsertMedia, signal?: AbortSignal) => {
      if (!editor) return;
      const finishInsertion = onMediaInsertionStart?.();
      if (finishInsertion) signal?.addEventListener("abort", finishInsertion, { once: true });
      const id = toast.loading(`Uploading ${file.name}…`);
      try {
        const kind = folder === "profile" || folder === "covers" ? "image" : undefined;
        const item = await uploadEditorialMedia(file, { alt, kind });
        const inserted = !signal?.aborted && !editor.isDestroyed && (insert ? insert(item) : insertMedia(editor, item));
        toast.success(inserted ? "Media inserted" : "Saved to the media library", { id });
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Upload failed", { id });
      } finally {
        if (finishInsertion) signal?.removeEventListener("abort", finishInsertion);
        finishInsertion?.();
      }
    },
    [editor, folder, onMediaInsertionStart],
  );

  const transactionState = useEditorState({
    editor,
    selector: ({ editor }) => editor ? toolbarState(editor) : null,
  });
  if (!editor) {
    return <div className={cn("rounded-2xl border border-border bg-white p-6 text-muted-foreground", className)} style={{ minHeight }}>Loading editor…</div>;
  }
  // The editor can mount before Tiptap publishes its first transaction snapshot.
  const state = transactionState ?? toolbarState(editor);

  return (
    <div className={cn("overflow-hidden rounded-2xl border border-input bg-white focus-within:ring-4 focus-within:ring-coral-400/20", className)}>
      <div role="toolbar" aria-label="Formatting" className="sticky top-0 z-10 flex flex-wrap items-center gap-0.5 border-b border-border bg-paper/95 p-2 backdrop-blur">
        <Tool label="Heading" on={state.h2} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 /></Tool>
        <Tool label="Subheading" on={state.h3} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}><Heading3 /></Tool>
        <Sep />
        <Tool label="Bold" on={state.bold} onClick={() => editor.chain().focus().toggleBold().run()}><Bold /></Tool>
        <Tool label="Italic" on={state.italic} onClick={() => editor.chain().focus().toggleItalic().run()}><Italic /></Tool>
        <Tool label="Underline" on={state.underline} onClick={() => editor.chain().focus().toggleUnderline().run()}><UnderlineIcon /></Tool>
        <Tool label="Link" on={state.link} onClick={() => setPanel("link")}><Link2 /></Tool>
        <Sep />
        <Tool label="Bulleted list" on={state.ul} onClick={() => editor.chain().focus().toggleBulletList().run()}><List /></Tool>
        <Tool label="Numbered list" on={state.ol} onClick={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered /></Tool>
        <Tool label="Quote" on={state.quote} onClick={() => editor.chain().focus().toggleBlockquote().run()}><Quote /></Tool>
        <Tool label="Divider" onClick={() => editor.chain().focus().setHorizontalRule().run()}><Minus /></Tool>
        <Sep />
        <Tool label="Align left" on={state.left} onClick={() => editor.chain().focus().setTextAlign("left").run()}><AlignLeft /></Tool>
        <Tool label="Align centre" on={state.center} onClick={() => editor.chain().focus().setTextAlign("center").run()}><AlignCenter /></Tool>
        <Tool label="Align right" on={state.right} onClick={() => editor.chain().focus().setTextAlign("right").run()}><AlignRight /></Tool>
        <Sep />
        <Tool buttonRef={imageTrigger} label="Insert image" onClick={() => setPanel("image")}><ImagePlus /></Tool>
        <Tool label="Insert video" onClick={() => setPanel("video")}><Video /></Tool>
        <Sep />
        <Tool label="Undo" disabled={!state.canUndo} onClick={() => editor.chain().focus().undo().run()}><Undo2 /></Tool>
        <Tool label="Redo" disabled={!state.canRedo} onClick={() => editor.chain().focus().redo().run()}><Redo2 /></Tool>
        <span className="ml-auto pr-2 text-xs tabular-nums text-muted-foreground">{state.words} words</span>
      </div>
      <div className="px-5 py-6 sm:px-8">
        <EditorContent editor={editor} />
      </div>
      {editorialAi && <BodySuggestion editor={editor} context={editorialAi} />}

      <ImageDialog open={panel === "image"} onClose={() => setPanel(null)} editor={editor} onUpload={insertUpload} trigger={imageTrigger} />
      <VideoDialog open={panel === "video"} onClose={() => setPanel(null)} editor={editor} onUpload={insertUpload} />
      <LinkDialog open={panel === "link"} onClose={() => setPanel(null)} editor={editor} />
    </div>
  );
}

function BodySuggestion({ editor, context }: { editor: Editor; context: EditorialAi }) {
  const selectionVersion = useEditorState({
    editor,
    selector: ({ editor }) => bodySelectionVersion(editor.state),
  });
  return (
    <div className="border-t border-border px-5 py-3 sm:px-8">
      <AiSuggestionControl
        label="Rewrite selected text"
        invalidMessage="Select up to 1,400 characters of unformatted text in one paragraph or heading."
        staleMessage="The text, selection or article context changed. Request a new rewrite."
        selectionVersion={selectionVersion}
        getTarget={() => {
          const selection = captureBodySelection(editor.state);
          if (!selection) return null;
          const { getRevision, getSessionId, ...article } = context;
          return captureSuggestionTarget(
            { ...article, editorSessionId: getSessionId(), field: "body", text: selection.text },
            getRevision,
            (text) => {
              const transaction = applyBodySuggestion(editor.state, selection, text);
              if (!transaction) return false;
              editor.view.dispatch(transaction);
              return true;
            },
            () => !editor.isDestroyed && isBodySelectionCurrent(editor.state, selection),
          );
        }}
      />
    </div>
  );
}

function toolbarState(editor: Editor) {
  return {
    bold: editor.isActive("bold"), italic: editor.isActive("italic"), underline: editor.isActive("underline"),
    h2: editor.isActive("heading", { level: 2 }), h3: editor.isActive("heading", { level: 3 }),
    ul: editor.isActive("bulletList"), ol: editor.isActive("orderedList"), quote: editor.isActive("blockquote"),
    link: editor.isActive("link"), left: editor.isActive({ textAlign: "left" }),
    center: editor.isActive({ textAlign: "center" }), right: editor.isActive({ textAlign: "right" }),
    canUndo: editor.can().undo(), canRedo: editor.can().redo(),
    words: editor.storage.characterCount?.words?.() ?? 0,
  };
}

function Tool({ label, on, disabled, onClick, buttonRef, children }: {
  label: string;
  on?: boolean;
  disabled?: boolean;
  onClick: () => void;
  buttonRef?: React.Ref<HTMLButtonElement>;
  children: React.ReactNode;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()} // keep the text selection while clicking
      onClick={onClick}
      className={cn(
        "grid size-9 cursor-pointer place-items-center rounded-lg text-pine-900 transition-colors hover:bg-pine-900/10 disabled:cursor-not-allowed disabled:opacity-35 [&_svg]:size-[1.1rem]",
        on && "bg-pine-900 text-cream hover:bg-pine-900",
      )}
    >
      {children}
    </button>
  );
}
const Sep = () => <span aria-hidden className="mx-1 h-5 w-px bg-border" />;

function UploadButton({ accept, onFile, busy, children }: { accept: string; onFile: (f: File) => void; busy: boolean; children: React.ReactNode }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={ref} type="file" accept={accept} className="sr-only" tabIndex={-1} aria-hidden disabled={busy}
        onChange={(e) => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (file) onFile(file); }} />
      <Button type="button" variant="outline" disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? <Loader2 className="animate-spin" /> : <Upload />}{children}
      </Button>
    </>
  );
}

function useDialogUpload(onUpload: EditorUpload) {
  const current = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => () => current.current?.abort(), []);

  function stopInsertion() {
    current.current?.abort();
    current.current = null;
    setBusy(false);
  }

  async function start(file: File, alt: string, insert: InsertMedia) {
    current.current?.abort();
    const intent = new AbortController();
    current.current = intent;
    setBusy(true);
    try {
      await onUpload(file, alt, insert, intent.signal);
    } finally {
      if (current.current === intent) stopInsertion();
    }
  }

  return { busy, start, stopInsertion };
}

function ImageDialog({ open, onClose, editor, onUpload, trigger }: {
  open: boolean;
  onClose: () => void;
  editor: Editor;
  onUpload: EditorUpload;
  trigger: React.RefObject<HTMLButtonElement | null>;
}) {
  const [url, setUrl] = useState("");
  const alt = useRef<HTMLInputElement>(null);
  const { busy, start, stopInsertion } = useDialogUpload(onUpload);
  const inserted = useRef(false);
  function close() {
    stopInsertion();
    setUrl("");
    onClose();
  }

  function insertImage(item: MediaItem) {
    if (!insertMedia(editor, item)) return false;
    inserted.current = true;
    close();
    return true;
  }
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent className="max-w-3xl" onCloseAutoFocus={(event) => {
        event.preventDefault();
        if (inserted.current) editor.commands.focus();
        else trigger.current?.focus();
        inserted.current = false;
      }}>
        <DialogHeader>
          <DialogTitle>Add an image</DialogTitle>
          <DialogDescription>Upload a file, reuse a saved image or paste a link.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Label htmlFor="img-alt">Description (alt text)</Label>
          <Input id="img-alt" ref={alt} maxLength={200} placeholder="A person checking their blood pressure at home" />
        </div>
        <Tabs defaultValue="upload" onValueChange={(value) => {
          if (value !== "upload") stopInsertion();
        }}>
          <TabsList>
            <TabsTrigger value="upload">Upload</TabsTrigger>
            <TabsTrigger value="library">Media library</TabsTrigger>
            <TabsTrigger value="link">From a link</TabsTrigger>
          </TabsList>
          <TabsContent value="upload">
            <UploadButton accept={IMAGE_TYPES.join(",")} busy={busy} onFile={(file) => {
              void start(file, alt.current?.value ?? "", (item) => insertImage({ ...item, alt: alt.current?.value.trim() ?? "" }));
            }}>Choose an image</UploadButton>
            <p className="mt-3 text-sm text-muted-foreground">JPG, PNG, WebP, GIF or AVIF. Large photos are resized automatically.</p>
          </TabsContent>
          <TabsContent value="library">
            <MediaPicker onSelect={(item) => insertImage({ ...item, alt: alt.current?.value.trim() || item.alt })} />
          </TabsContent>
          <TabsContent value="link">
            <form
              className="grid gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!/^https:\/\//i.test(url.trim())) return toast.error("Paste a link that starts with https://");
                editor.chain().focus().setImage({ src: url.trim(), alt: alt.current?.value.trim() ?? "" }).run();
                inserted.current = true;
                close();
              }}
            >
              <Input aria-label="Image link" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" inputMode="url" />
              <DialogFooter><Button type="submit">Insert image</Button></DialogFooter>
            </form>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function VideoDialog({ open, onClose, editor, onUpload }: { open: boolean; onClose: () => void; editor: Editor; onUpload: EditorUpload }) {
  const [url, setUrl] = useState("");
  const { busy, start, stopInsertion } = useDialogUpload(onUpload);
  function close() {
    stopInsertion();
    setUrl("");
    onClose();
  }
  return (
    <Dialog open={open} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a video</DialogTitle>
          <DialogDescription>Paste a YouTube or Vimeo link, or upload an MP4 or WebM file.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const embed = toEmbedUrl(url);
            if (!embed) return toast.error("That link is not supported. Use YouTube, Vimeo or a direct MP4 or WebM link.");
            editor.chain().focus().setVideoEmbed(embed).run();
            close();
          }}
        >
          <Label htmlFor="vid-url">Video link</Label>
          <Input id="vid-url" value={url} onChange={(e) => { stopInsertion(); setUrl(e.target.value); }} placeholder="https://www.youtube.com/watch?v=…" inputMode="url" />
          <DialogFooter><Button type="submit">Insert video</Button></DialogFooter>
        </form>
        <div className="flex items-center gap-4 border-t border-border pt-4">
          <UploadButton accept={VIDEO_TYPES.join(",")} busy={busy} onFile={(file) => {
            void start(file, "", (item) => {
              if (!insertMedia(editor, item)) return false;
              close();
              return true;
            });
          }}>
            Upload a video file
          </UploadButton>
          <p className="text-sm text-muted-foreground">Up to 50 MiB.</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function LinkDialog({ open, onClose, editor }: { open: boolean; onClose: () => void; editor: Editor }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Link</DialogTitle><DialogDescription>Select some text first, then add the address it should open.</DialogDescription></DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const href = String(new FormData(e.currentTarget).get("href") ?? "").trim();
            const destination = /^[/?#.]|^[a-z][a-z0-9+.-]*:/i.test(href) ? href : `https://${href}`;
            if (!href) editor.chain().focus().extendMarkRange("link").unsetLink().run();
            else {
              if (!isArticleLinkUrl(destination)) return void toast.error("Enter a valid link address.");
              editor.chain().focus().extendMarkRange("link").setLink({ href: destination }).run();
            }
            onClose();
          }}
        >
          <Input name="href" aria-label="Link address" defaultValue={editor.getAttributes("link").href ?? ""} placeholder="https://…" inputMode="url" autoFocus />
          <DialogFooter>
            {editor.isActive("link") && <Button type="button" variant="outline" onClick={() => { editor.chain().focus().extendMarkRange("link").unsetLink().run(); onClose(); }}>Remove link</Button>}
            <Button type="submit">Save link</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
