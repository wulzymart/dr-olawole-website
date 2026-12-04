"use client";

import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState, type JSONContent } from "@tiptap/react";
import { Bold, Italic, List, ListOrdered, Underline } from "lucide-react";
import { publishConsultation, readPreviousConsultation, saveConsultation } from "@/app/actions/consultations";
import { consultationExtensions } from "@/lib/consultations/editor";
import type { readConsultationWorkspace } from "@/lib/consultations/service";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { addConsultationSelection } from "./consultation-selection";

type Workspace = Extract<Awaited<ReturnType<typeof readConsultationWorkspace>>, { status: "ok" }>;
type Visit = Workspace["history"][number];
type Draft = { note: JSONContent; draft: string };

const EMPTY_NOTE: JSONContent = { type: "doc", content: [{ type: "paragraph" }] };
const CONFIRM_LEAVE = "Leave this booking? Unsaved consultation changes will be lost.";
const SAVE_ERRORS = {
  conflict: "This consultation changed in another tab. Your edits are still here. Open the saved version in a new tab to review and reconcile your changes.",
  invalid: "Check the note and summary length before trying again.",
  forbidden: "You no longer have access to save this consultation.",
  unavailable: "The consultation could not be saved. Your edits are still here.",
};

export function ConsultationWorkspace({ bookingId, timezone, initial }: {
  bookingId: string;
  timezone: string;
  initial: Workspace;
}) {
  const [note, setNote] = useState(initial.note ?? EMPTY_NOTE);
  const [draft, setDraft] = useState<string>(initial.draft);
  const [saved, setSaved] = useState({ note, draft, revision: initial.revision, publishedAt: initial.publishedAt });
  const [preview, setPreview] = useState<Draft | null>(null);
  const [working, setWorking] = useState(false);
  const submitting = useRef(false);
  const [conflict, setConflict] = useState(false);
  const [feedback, setFeedback] = useState<null | { text: string; error?: boolean }>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const dirty = saved.draft !== draft || JSON.stringify(saved.note) !== JSON.stringify(note);

  useEffect(() => {
    if (!dirty && !working) return;
    function warnBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    function warnBeforeLink(event: MouseEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      if (link.pathname === window.location.pathname && link.search === window.location.search && link.origin === window.location.origin) return;
      if (!window.confirm(CONFIRM_LEAVE)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    function warnBeforeSignOut(event: SubmitEvent) {
      if (!(event.target instanceof HTMLFormElement) || !event.target.hasAttribute("data-dashboard-sign-out")) return;
      if (!window.confirm(CONFIRM_LEAVE)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    // A same-document history traversal bypasses both link clicks and beforeunload.
    // The native API lets browsers that support it cancel user-initiated traversal.
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    function warnBeforeTraversal(event: Event) {
      const traversal = event as Event & {
        navigationType?: string;
        destination?: { sameDocument: boolean };
        hashChange?: boolean;
      };
      if (
        traversal.cancelable && traversal.navigationType === "traverse" &&
        traversal.destination?.sameDocument && !traversal.hashChange &&
        !window.confirm(CONFIRM_LEAVE)
      ) event.preventDefault();
    }
    window.addEventListener("beforeunload", warnBeforeUnload);
    document.addEventListener("click", warnBeforeLink, true);
    document.addEventListener("submit", warnBeforeSignOut, true);
    navigation?.addEventListener("navigate", warnBeforeTraversal);
    return () => {
      window.removeEventListener("beforeunload", warnBeforeUnload);
      document.removeEventListener("click", warnBeforeLink, true);
      document.removeEventListener("submit", warnBeforeSignOut, true);
      navigation?.removeEventListener("navigate", warnBeforeTraversal);
    };
  }, [dirty, working]);

  const editor = useEditor({
    immediatelyRender: false,
    extensions: consultationExtensions,
    content: initial.note ?? EMPTY_NOTE,
    editorProps: {
      attributes: {
        class: "tiptap rich min-h-40 px-4 py-3 focus:outline-none",
        role: "textbox",
        "aria-label": "Private consultation note",
        "aria-multiline": "true",
        spellcheck: "false",
      },
    },
    onUpdate: ({ editor }) => setNote(editor.getJSON()),
  });
  const selection = useEditorState({
    editor,
    selector: ({ editor }) => {
      if (!editor) return null;
      const { from, to } = editor.state.selection;
      return {
        text: addConsultationSelection("", editor.state.doc, from, to),
        bold: editor.isActive("bold"),
        italic: editor.isActive("italic"),
        underline: editor.isActive("underline"),
        bulleted: editor.isActive("bulletList"),
        ordered: editor.isActive("orderedList"),
      };
    },
  });

  async function persist(snapshot: Draft, share: boolean) {
    if (submitting.current || conflict) return;
    submitting.current = true;
    setWorking(true);
    setFeedback(null);
    const write = share ? publishConsultation : saveConsultation;
    try {
      const result = await write({ bookingId, revision: saved.revision, ...snapshot });
      if (result.status === "ok") {
        setSaved({ ...snapshot, revision: result.revision, publishedAt: result.publishedAt });
        setFeedback({ text: share ? "Summary shared." : "Consultation saved." });
        if (share) setPreview(null);
      } else {
        setFeedback({ text: SAVE_ERRORS[result.status], error: true });
        if (result.status === "conflict") setConflict(true);
      }
    } catch {
      setFeedback({ text: SAVE_ERRORS.unavailable, error: true });
    } finally {
      submitting.current = false;
      setWorking(false);
    }
  }

  const message = feedback && (
    <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
      {feedback.text}
    </p>
  );
  const openSavedVersion = conflict && (
    <a href={`/dashboard/bookings/${bookingId}`} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-coral-700 underline underline-offset-4">
      Open saved consultation in a new tab
    </a>
  );

  return (
    <section aria-label="Consultation" className="mb-8 grid min-w-0 items-start gap-5 lg:grid-cols-[2fr_1fr]">
      <div className="grid min-w-0 gap-5">
        <Card>
          <CardContent className="grid gap-4 p-4 sm:p-6">
            <div>
              <h2 className="font-display text-2xl font-semibold">Private consultation note</h2>
              <p className="text-sm text-muted-foreground">Visible only to you</p>
            </div>
            <div className="overflow-hidden rounded-lg border border-input bg-white focus-within:ring-2 focus-within:ring-pine-700/30">
              {editor ? (
                <>
                  <div role="group" aria-label="Note formatting" className="flex flex-wrap gap-1 border-b border-border bg-paper p-2">
                    {[
                      { label: "Bold", icon: Bold, pressed: selection?.bold ?? false, toggle: () => editor.chain().focus().toggleBold().run() },
                      { label: "Italic", icon: Italic, pressed: selection?.italic ?? false, toggle: () => editor.chain().focus().toggleItalic().run() },
                      { label: "Underline", icon: Underline, pressed: selection?.underline ?? false, toggle: () => editor.chain().focus().toggleUnderline().run() },
                      { label: "Bulleted list", icon: List, pressed: selection?.bulleted ?? false, toggle: () => editor.chain().focus().toggleBulletList().run() },
                      { label: "Numbered list", icon: ListOrdered, pressed: selection?.ordered ?? false, toggle: () => editor.chain().focus().toggleOrderedList().run() },
                    ].map(({ label, icon: Icon, pressed, toggle }) => (
                      <Button key={label} type="button" variant={pressed ? "default" : "ghost"} size="icon" title={label} aria-label={label} aria-pressed={pressed} onMouseDown={(event) => event.preventDefault()} onClick={toggle}>
                        <Icon aria-hidden />
                      </Button>
                    ))}
                  </div>
                  <EditorContent editor={editor} />
                </>
              ) : <p className="p-4 text-sm text-muted-foreground">Loading editor…</p>}
            </div>
            <div aria-live="polite" className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                disabled={!selection?.text}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (!editor) return;
                  const { from, to } = editor.state.selection;
                  setDraft((current) => addConsultationSelection(current, editor.state.doc, from, to));
                  if (!conflict) setFeedback({ text: "Selection added to the summary draft." });
                }}
              >
                Add selection to summary
              </Button>
              {dirty && <span className="text-sm text-muted-foreground">Unsaved changes</span>}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="grid gap-4 p-4 sm:p-6">
            <div>
              <h2 className="font-display text-2xl font-semibold"><label htmlFor="consultation-draft">Patient summary</label></h2>
              <p className="text-sm text-muted-foreground">
                {saved.publishedAt ? `Last shared ${fmtDateTime(saved.publishedAt, timezone)}` : "Private draft"}
              </p>
            </div>
            <Textarea id="consultation-draft" spellCheck={false} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Add text from your note, then edit it here." />
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" disabled={!editor || !dirty || working || conflict} onClick={() => persist({ note, draft }, false)}>Save consultation</Button>
              <Button type="button" disabled={!editor || !draft.trim() || working || conflict} onClick={() => {
                setFeedback(null);
                setPreview({ note, draft });
              }}>Preview summary</Button>
            </div>
            {!preview && message}
            {!preview && openSavedVersion}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="p-4 sm:p-6">
          <h2 className="hidden font-display text-xl font-semibold lg:block">Previous consultations</h2>
          <button type="button" className="w-full text-left font-display text-xl font-semibold lg:hidden" aria-expanded={historyOpen} aria-controls="consultation-history" onClick={() => setHistoryOpen((open) => !open)}>
            Previous consultations <span className="ml-1 text-sm text-muted-foreground">{historyOpen ? "Hide" : "Show"}</span>
          </button>
          <div id="consultation-history" className={historyOpen ? "mt-3" : "mt-3 hidden lg:block"}>
            {initial.history.length ? initial.history.map((visit) => (
              <ConsultationHistoryEntry key={visit.bookingId} bookingId={bookingId} visit={visit} timezone={timezone} />
            )) : <p className="text-sm text-muted-foreground">No previous consultations for this booking.</p>}
          </div>
        </CardContent>
      </Card>

      <Dialog open={preview !== null} onOpenChange={(open) => { if (!open && !working) setPreview(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Patient preview</DialogTitle>
            <DialogDescription>The patient will be able to read this summary on their booking.</DialogDescription>
          </DialogHeader>
          <p className="max-h-[45vh] overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border p-4">{preview?.draft}</p>
          {message}
          {openSavedVersion}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={working} onClick={() => setPreview(null)}>Back to draft</Button>
            <Button type="button" disabled={working || !preview || conflict} onClick={() => preview && persist(preview, true)}>
              {working ? "Sharing…" : "Share summary"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function ConsultationHistoryEntry({ bookingId, visit, timezone }: { bookingId: string; visit: Visit; timezone: string }) {
  const [note, setNote] = useState<JSONContent | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState(false);

  async function loadNote() {
    setWorking(true);
    setError(false);
    try {
      const result = await readPreviousConsultation(bookingId, visit.bookingId);
      if (result.status === "ok") setNote(result.note);
      else setError(true);
    } catch {
      setError(true);
    } finally {
      setWorking(false);
    }
  }

  return (
    <details className="border-t border-border py-3" onToggle={(event) => {
      if (event.currentTarget.open && !note && !working) void loadNote();
    }}>
      <summary className="cursor-pointer font-semibold">{fmtDate(visit.startAt, timezone)} · {visit.serviceName}</summary>
      {working && <p className="mt-2 text-sm text-muted-foreground" role="status">Opening note…</p>}
      {error && <p className="mt-2 text-sm text-destructive" role="alert">Could not open this note. Close and reopen it to retry.</p>}
      {note && <PreviousNote note={note} />}
    </details>
  );
}

function PreviousNote({ note }: { note: JSONContent }) {
  const editor = useEditor({
    immediatelyRender: false,
    editable: false,
    extensions: consultationExtensions,
    content: note,
    editorProps: { attributes: { class: "tiptap rich break-words text-sm" } },
  });
  return <EditorContent className="mt-3" editor={editor} />;
}
