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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useSave } from "./settings-forms";
import { deleteFaq, saveFaq } from "@/app/dashboard/content/actions";
import type { Faq } from "@/lib/types";

interface Draft {
  id?: string;
  question: string;
  answer: string;
  category: string;
  is_active: boolean;
  sort_order: string;
}

const blank = (n: number): Draft => ({
  question: "",
  answer: "",
  category: "",
  is_active: true,
  sort_order: String(n),
});

const fromFaq = (f: Faq): Draft => ({
  id: f.id,
  question: f.question,
  answer: f.answer,
  category: f.category ?? "",
  is_active: f.is_active,
  sort_order: String(f.sort_order),
});

export function FaqManager({ faqs }: { faqs: Faq[] }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const { pending, run } = useSave();

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    run(async () => {
      const r = await saveFaq({
        ...draft,
        category: draft.category || null,
        sort_order: Number(draft.sort_order || 0),
      });
      if (r.ok) setDraft(null);
      return r;
    });
  }

  return (
    <>
      <div className="mb-6 flex justify-end">
        <Button onClick={() => setDraft(blank(faqs.length + 1))}>
          <Plus /> New question
        </Button>
      </div>

      {faqs.length === 0 ? (
        <div className="rounded-2xl border border-dashed py-16 text-center">
          <p className="font-display text-xl font-semibold">No questions yet</p>
          <p className="mt-1 text-muted-foreground">Add the questions patients ask most, with the answer you would give in clinic.</p>
        </div>
      ) : (
        <ul className="grid gap-4">
          {faqs.map((f) => (
            <li key={f.id} className="rounded-2xl border bg-card p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-display text-xl font-semibold leading-tight">{f.question}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {f.category ? `${f.category} · ` : ""}Order {f.sort_order}
                  </p>
                </div>
                {!f.is_active && <Badge variant="muted">Hidden</Badge>}
              </div>
              <p className="mt-3 line-clamp-3 text-sm text-muted-foreground">{f.answer}</p>
              <div className="mt-4 flex gap-2">
                <Button variant="outline" size="sm" onClick={() => setDraft(fromFaq(f))}>
                  <Pencil /> Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    if (!confirm(`Delete "${f.question}"?`)) return;
                    run(() => deleteFaq(f.id));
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
            <DialogTitle>{draft?.id ? "Edit question" : "New question"}</DialogTitle>
            <DialogDescription>Write the question the way a patient would ask it, then answer plainly.</DialogDescription>
          </DialogHeader>
          {draft && (
            <form onSubmit={submit} className="grid gap-5">
              <Field label="Question" htmlFor="faq-question">
                <Input id="faq-question" value={draft.question} onChange={(e) => set("question", e.target.value)} required maxLength={200} />
              </Field>
              <Field label="Answer" htmlFor="faq-answer" hint="Plain text. Keep it short enough to read in one sitting.">
                <Textarea id="faq-answer" rows={4} value={draft.answer} onChange={(e) => set("answer", e.target.value)} required maxLength={2000} />
              </Field>
              <div className="grid gap-5 sm:grid-cols-2">
                <Field label="Category" htmlFor="faq-category" hint="Optional. Groups related questions.">
                  <Input id="faq-category" value={draft.category} onChange={(e) => set("category", e.target.value)} maxLength={60} />
                </Field>
                <Field label="Order on the page (1 is first)" htmlFor="faq-order">
                  <Input id="faq-order" type="number" min={0} max={9999} value={draft.sort_order} onChange={(e) => set("sort_order", e.target.value)} />
                </Field>
              </div>
              <div className="flex items-center gap-3">
                <Switch id="faq-active" checked={draft.is_active} onCheckedChange={(v) => set("is_active", v)} />
                <Label htmlFor="faq-active">Visible on the site</Label>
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
