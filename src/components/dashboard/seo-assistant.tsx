"use client";

import { useState } from "react";
import { Check, Loader2, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { aiOutputSchemas } from "@/lib/social/ai/contracts";
import { slugify } from "@/lib/utils";
import type { EditorValue } from "@/components/editor/rich-editor";

/** Fields the assistant can fill. Only the keys present are applied. */
export type SeoFields = { seoTitle?: string; seoDescription?: string; slug?: string };

type SeoSuggestion = { seoTitle: string; seoDescription: string; slug: string };

const MAX_BODY_CHARS = 20_000;
const TITLE_GUIDE = 60;
const DESCRIPTION_GUIDE = 155;
const SLUG_GUIDE = 90;

const ENTITIES: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", hellip: "…",
};

function safeCodePoint(code: number): string {
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
}

/** Small client-side counterpart of the server's HTML-to-text helper. */
function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
      const key = entity.toLowerCase();
      if (key.startsWith("#x")) return safeCodePoint(Number.parseInt(key.slice(2), 16));
      if (key.startsWith("#")) return safeCodePoint(Number.parseInt(key.slice(1), 10));
      return ENTITIES[key] ?? match;
    });
}

function jsonToText(node: unknown): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(jsonToText).join(" ");
  if (!node || typeof node !== "object") return "";
  const { type, text, content } = node as { type?: unknown; text?: unknown; content?: unknown };
  const own = typeof text === "string" ? text : type === "hardBreak" ? " " : "";
  return [own, jsonToText(content)].filter(Boolean).join(" ");
}

/** Plain text of the article body: Tiptap JSON when present, otherwise the HTML. */
function plainEditorText({ html, json }: EditorValue): string {
  const text = json == null ? htmlToText(html) : jsonToText(json);
  return text.replace(/\s+/g, " ").trim().slice(0, MAX_BODY_CHARS);
}

function SuggestionRow({ label, value, guide, hint, disabled, onApply }: {
  label: string;
  value: string;
  guide: number;
  hint?: string;
  disabled?: boolean;
  onApply: () => void;
}) {
  const over = value.length > guide;
  return (
    <li className="grid gap-2 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold">{label}</span>
        <span className="flex items-center gap-2">
          <Badge
            variant={over ? "warning" : "success"}
            title={over ? `Longer than the ${guide}-character guidance` : `Within the ${guide}-character guidance`}
          >
            {value.length}/{guide}
          </Badge>
          <Button type="button" size="sm" variant="outline" disabled={!value || disabled} aria-label={`Apply suggested ${label.toLowerCase()}`} onClick={onApply}>
            <Check /> Apply
          </Button>
        </span>
      </div>
      <p className="break-words text-sm text-muted-foreground">{value || "No suggestion for this field."}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </li>
  );
}

/**
 * Proposes a search title, description and slug for the article. Suggestions
 * are proposals: each field is written only when its own Apply button is used.
 */
export function SeoAssistant({ title, getBody, canEditSlug, onApply }: {
  title: string;
  /** The editor body lives in a ref (typing does not re-render the form), so it is read when the request starts. */
  getBody: () => EditorValue;
  /** Slugs are fixed after the first save, so the slug row is only actionable on new articles. */
  canEditSlug: boolean;
  onApply: (fields: SeoFields) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [suggestion, setSuggestion] = useState<SeoSuggestion | null>(null);

  async function suggest() {
    if (busy) return;
    const articleTitle = title.trim();
    const articleBody = plainEditorText(getBody());
    if (!articleTitle || !articleBody) {
      setError("Add a title and some article text before asking for SEO suggestions.");
      return;
    }
    setBusy(true);
    setError("");
    setSuggestion(null);
    try {
      const response = await fetch("/api/social/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "seo", title: articleTitle.slice(0, 300), body: articleBody }),
      });
      const data = (await response.json().catch(() => null)) as { result?: unknown; error?: unknown } | null;
      if (!response.ok) {
        setError(typeof data?.error === "string" ? data.error : "AI is temporarily unavailable.");
        return;
      }
      const parsed = aiOutputSchemas.seo.safeParse(data?.result);
      if (!parsed.success) {
        setError("Could not read the AI reply. Try again.");
        return;
      }
      setSuggestion({ ...parsed.data, slug: slugify(parsed.data.slug) });
    } catch {
      setError("Could not reach AI. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="SEO assistant" className="grid gap-3 rounded-xl border border-border bg-mint-50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="grid gap-1">
          <p className="flex items-center gap-2 text-sm font-semibold"><Sparkles className="size-4" /> SEO assistant</p>
          <p className="text-xs text-muted-foreground">Nothing changes until you apply a suggestion.</p>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void suggest()}>
          {busy ? <Loader2 className="animate-spin" /> : <Sparkles />}
          {busy ? "Suggesting…" : "Suggest SEO"}
        </Button>
      </div>
      {busy && <p role="status" className="text-sm text-muted-foreground">Reading the article and drafting suggestions…</p>}
      {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
      {suggestion && (
        <ul className="grid gap-2">
          <SuggestionRow label="Search title" value={suggestion.seoTitle} guide={TITLE_GUIDE} onApply={() => onApply({ seoTitle: suggestion.seoTitle })} />
          <SuggestionRow label="Search description" value={suggestion.seoDescription} guide={DESCRIPTION_GUIDE} onApply={() => onApply({ seoDescription: suggestion.seoDescription })} />
          <SuggestionRow label="Web address ending" value={suggestion.slug} guide={SLUG_GUIDE} hint={canEditSlug ? undefined : "New articles only"} disabled={!canEditSlug} onApply={() => onApply({ slug: suggestion.slug })} />
        </ul>
      )}
    </section>
  );
}
