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
import { deleteTestimonial, saveTestimonial } from "@/app/dashboard/content/actions";
import type { Testimonial } from "@/lib/types";

interface Draft {
  id?: string;
  author_name: string;
  context: string;
  quote: string;
  consent_confirmed: boolean;
  is_active: boolean;
  is_featured: boolean;
  sort_order: string;
}

const blank = (n: number): Draft => ({
  author_name: "",
  context: "",
  quote: "",
  consent_confirmed: false,
  is_active: true,
  is_featured: false,
  sort_order: String(n),
});

const fromTestimonial = (t: Testimonial): Draft => ({
  id: t.id,
  author_name: t.author_name,
  context: t.context,
  quote: t.quote,
  consent_confirmed: t.consent_confirmed,
  is_active: t.is_active,
  is_featured: t.is_featured,
  sort_order: String(t.sort_order),
});

export function TestimonialManager({ testimonials }: { testimonials: Testimonial[] }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const { pending, run } = useSave();

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    run(async () => {
      const r = await saveTestimonial({
        ...draft,
        sort_order: Number(draft.sort_order || 0),
      });
      if (r.ok) setDraft(null);
      return r;
    });
  }

  return (
    <>
      <div className="mb-6 flex justify-end">
        <Button onClick={() => setDraft(blank(testimonials.length + 1))}>
          <Plus /> New testimonial
        </Button>
      </div>

      {testimonials.length === 0 ? (
        <div className="rounded-2xl border border-dashed py-16 text-center">
          <p className="font-display text-xl font-semibold">No testimonials yet</p>
          <p className="mt-1 text-muted-foreground">Add kind words from people you have cared for, but only once they have given written consent to publish.</p>
        </div>
      ) : (
        <ul className="grid gap-4">
          {testimonials.map((t) => (
            <li key={t.id} className="rounded-2xl border bg-card p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-display text-xl font-semibold leading-tight">{t.author_name}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {t.context ? `${t.context} · ` : ""}Order {t.sort_order}
                  </p>
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                  {t.is_featured && <Badge variant="coral">Featured</Badge>}
                  {!t.is_active && <Badge variant="muted">Hidden</Badge>}
                  {!t.consent_confirmed && <Badge variant="danger">Needs consent</Badge>}
                </div>
              </div>
              <blockquote className="mt-3 line-clamp-3 border-l-2 pl-4 text-sm text-muted-foreground">“{t.quote}”</blockquote>
              <div className="mt-4 flex gap-2">
                <Button variant="outline" size="sm" onClick={() => setDraft(fromTestimonial(t))}>
                  <Pencil /> Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    if (!confirm(`Delete the testimonial from "${t.author_name}"?`)) return;
                    run(() => deleteTestimonial(t.id));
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
            <DialogTitle>{draft?.id ? "Edit testimonial" : "New testimonial"}</DialogTitle>
            <DialogDescription>Quote the person in their own words. Nothing appears on the public site without recorded written consent.</DialogDescription>
          </DialogHeader>
          {draft && (
            <form onSubmit={submit} className="grid gap-5">
              <Field label="Name to show" htmlFor="testimonial-author" hint="Initials or a first name are fine if that is what they agreed to.">
                <Input id="testimonial-author" value={draft.author_name} onChange={(e) => set("author_name", e.target.value)} required maxLength={80} />
              </Field>
              <Field label="Context" htmlFor="testimonial-context" hint="Optional. For example: seen for a family consultation, 2026.">
                <Input id="testimonial-context" value={draft.context} onChange={(e) => set("context", e.target.value)} maxLength={120} />
              </Field>
              <Field label="Quote" htmlFor="testimonial-quote" hint="Their words, not a medical claim or an outcome promise.">
                <Textarea id="testimonial-quote" rows={4} value={draft.quote} onChange={(e) => set("quote", e.target.value)} required maxLength={600} />
              </Field>
              <div className="grid gap-5 sm:grid-cols-2">
                <Field label="Order on the page (1 is first)" htmlFor="testimonial-order">
                  <Input id="testimonial-order" type="number" min={0} max={9999} value={draft.sort_order} onChange={(e) => set("sort_order", e.target.value)} />
                </Field>
                <div className="grid gap-3">
                  <div className="flex items-center gap-3">
                    <Switch id="testimonial-featured" checked={draft.is_featured} onCheckedChange={(v) => set("is_featured", v)} />
                    <Label htmlFor="testimonial-featured">Feature first</Label>
                  </div>
                  <div className="flex items-center gap-3">
                    <Switch id="testimonial-active" checked={draft.is_active} onCheckedChange={(v) => set("is_active", v)} />
                    <Label htmlFor="testimonial-active">Visible on the site</Label>
                  </div>
                </div>
              </div>
              <div className="rounded-xl border bg-muted/40 p-4">
                <div className="flex items-center gap-3">
                  <Switch id="testimonial-consent" checked={draft.consent_confirmed} onCheckedChange={(v) => set("consent_confirmed", v)} />
                  <Label htmlFor="testimonial-consent">Written consent to publish</Label>
                </div>
                <p className="mt-2 text-sm text-muted-foreground">
                  {draft.consent_confirmed
                    ? "Consent is recorded. This can appear on the public site while it is visible."
                    : "No consent on file. This stays off the public site even if it is marked visible."}
                </p>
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
