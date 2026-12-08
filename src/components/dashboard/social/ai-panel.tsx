"use client";

import { useState } from "react";
import { Check, Loader2, Search, Sparkles, X } from "lucide-react";
import { KeywordResearch } from "@/components/dashboard/keyword-research";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { TargetKeyword } from "@/lib/seo/keyword-types";
import { aiOutputSchemas, clampToLimit, type AiAction } from "@/lib/social/ai/contracts";
import { normalizeHashtags } from "@/lib/social/hashtags";
import { PLATFORM_LABELS, textLimit } from "@/lib/social/platforms";
import type { Platform } from "@/lib/social/types";

/** One carousel slide proposed by the AI panel. */
export interface AiSlide {
  title: string;
  body: string;
}

/** A proposal from the AI panel. The composer applies only what the user chooses. */
export interface AiPatch {
  caption?: string;
  hooks?: string[];
  thread?: string[];
  slides?: AiSlide[];
  hashtags?: string[];
}

type PanelAction = "hooks" | "caption" | "thread" | "carousel" | "hashtags" | "variants";

const ACTIONS: { action: PanelAction; label: string; maxText: number }[] = [
  { action: "hooks", label: "Hooks", maxText: 4_000 },
  { action: "caption", label: "Caption", maxText: 4_000 },
  { action: "thread", label: "Thread", maxText: 8_000 },
  { action: "carousel", label: "Carousel", maxText: 8_000 },
  { action: "hashtags", label: "Hashtags", maxText: 4_000 },
  { action: "variants", label: "Variants", maxText: 4_000 },
];

type Suggestion =
  | { id: string; kind: "hook"; label: string; value: string }
  | { id: string; kind: "caption"; label: string; value: string }
  | { id: string; kind: "thread"; label: string; value: string[] }
  | { id: string; kind: "slides"; label: string; value: AiSlide[] }
  | { id: string; kind: "hashtags"; label: string; value: string[] };

function id(): string {
  return crypto.randomUUID();
}

function requestFor(action: PanelAction, text: string, platform: Platform): AiAction {
  switch (action) {
    case "hooks":
      return { action: "hooks", text, platform };
    case "caption":
      return { action: "caption", text, platform };
    case "thread":
      return { action: "thread", text };
    case "carousel":
      return { action: "carousel", text, platform };
    case "hashtags":
      return { action: "hashtags", text, platform };
    case "variants":
      return { action: "variants", text, platforms: [platform] };
  }
}

/** Reads one API result into suggestions, throwing when the reply has the wrong shape. */
function suggestionsFrom(action: PanelAction, result: unknown, platform: Platform): Suggestion[] {
  switch (action) {
    case "hooks":
      return aiOutputSchemas.hooks.parse(result).hooks.map((hook) => ({
        id: id(),
        kind: "hook",
        label: "Hook",
        value: hook,
      }));
    case "caption":
      return [{
        id: id(),
        kind: "caption",
        label: "Caption",
        value: aiOutputSchemas.caption.parse(result).caption,
      }];
    case "variants": {
      const variant = aiOutputSchemas.variants.parse(result).variants[platform];
      return variant
        ? [{ id: id(), kind: "caption", label: `${PLATFORM_LABELS[platform]} variant`, value: variant }]
        : [];
    }
    case "thread":
      return [{
        id: id(),
        kind: "thread",
        label: "Thread",
        value: aiOutputSchemas.thread.parse(result).parts,
      }];
    case "carousel":
      return [{
        id: id(),
        kind: "slides",
        label: "Carousel outline",
        value: aiOutputSchemas.carousel.parse(result).slides,
      }];
    case "hashtags":
      return [{
        id: id(),
        kind: "hashtags",
        label: "Hashtags",
        value: aiOutputSchemas.hashtags.parse(result).hashtags,
      }];
  }
}

function SuggestionPreview({ suggestion }: { suggestion: Suggestion }) {
  switch (suggestion.kind) {
    case "thread":
      return (
        <ol className="grid gap-2">
          {suggestion.value.map((part, index) => (
            <li key={index} className="whitespace-pre-wrap break-words rounded-lg bg-mint-50 p-2 text-sm">
              <span className="font-semibold">{index + 1}. </span>
              {part}
            </li>
          ))}
        </ol>
      );
    case "slides":
      return (
        <ol className="grid gap-2">
          {suggestion.value.map((slide, index) => (
            <li key={index} className="rounded-lg bg-mint-50 p-2 text-sm">
              <span className="block font-semibold">{index + 1}. {slide.title || "Untitled slide"}</span>
              <span className="block whitespace-pre-wrap break-words text-muted-foreground">{slide.body}</span>
            </li>
          ))}
        </ol>
      );
    case "hashtags":
      return <p className="break-words text-sm">{suggestion.value.join(" ")}</p>;
    default:
      return <p className="whitespace-pre-wrap break-words text-sm">{suggestion.value}</p>;
  }
}

/**
 * Runs the composer AI actions and lists the results as proposals. Applying a
 * caption or a hook clamps it to the platform limit first; nothing reaches the
 * composer until the user clicks Apply.
 */
export function AiPanel({
  platform,
  text,
  keyword,
  onKeywordChange,
  onApply,
}: {
  platform: Platform;
  text: string;
  /** Target keyword chosen in the composer, shared by its channel tabs. */
  keyword: TargetKeyword | null;
  onKeywordChange: (keyword: TargetKeyword | null) => void;
  onApply: (patch: AiPatch) => void;
}) {
  const [busy, setBusy] = useState<PanelAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shortened, setShortened] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [keywordsOpen, setKeywordsOpen] = useState(false);

  const disabled = !text.trim() || busy !== null;

  async function run(action: PanelAction) {
    const spec = ACTIONS.find((item) => item.action === action);
    if (!spec) return;
    setBusy(action);
    setError(null);
    setShortened(null);
    setSuggestions([]);
    // The keyword rides along as context without pushing the text over the
    // action's contract limit.
    const suffix = keyword ? `\n\nTarget keyword: ${keyword.keyword}` : "";
    const prompt = `${clampToLimit(text, spec.maxText - suffix.length)}${suffix}`;
    try {
      const response = await fetch("/api/social/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestFor(action, prompt, platform)),
      });
      const data = (await response.json().catch(() => null)) as { result?: unknown; error?: string } | null;
      if (!response.ok) {
        setError(data?.error ?? "AI is temporarily unavailable.");
        return;
      }
      if (!data || data.result === undefined) {
        setError("AI is temporarily unavailable.");
        return;
      }
      try {
        const next = suggestionsFrom(action, data.result, platform);
        if (next.length === 0) {
          setError("No suggestions came back for this network. Try again.");
          return;
        }
        setSuggestions(next);
      } catch {
        setError("Could not read the AI reply. Try again.");
      }
    } catch {
      setError("Could not reach AI. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  function dismiss(suggestionId: string) {
    setSuggestions((current) => current.filter((item) => item.id !== suggestionId));
  }

  function apply(suggestion: Suggestion) {
    setShortened(null);
    if (suggestion.kind === "hook" || suggestion.kind === "caption") {
      const limit = textLimit(platform);
      const value = clampToLimit(suggestion.value, limit);
      if (value !== suggestion.value) setShortened(`Shortened to fit ${PLATFORM_LABELS[platform]}.`);
      if (suggestion.kind === "hook") onApply({ hooks: [value] });
      else onApply({ caption: value });
    } else if (suggestion.kind === "thread") {
      onApply({ thread: suggestion.value });
    } else if (suggestion.kind === "slides") {
      onApply({ slides: suggestion.value });
    } else {
      onApply({ hashtags: suggestion.value });
    }
    dismiss(suggestion.id);
  }

  return (
    <section aria-label="AI assist" className="grid gap-4 rounded-xl border border-border bg-mint-50 p-4">
      <div className="grid gap-1">
        <p className="flex items-center gap-2 font-display text-lg font-semibold">
          <Sparkles className="size-5" /> AI assist
        </p>
        <p className="text-sm text-muted-foreground">
          Ideas for {PLATFORM_LABELS[platform]}. Nothing changes until you apply a suggestion.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {ACTIONS.map(({ action, label }) => (
          <Button
            key={action}
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => void run(action)}
          >
            {busy === action && <Loader2 className="animate-spin" />}
            {label}
          </Button>
        ))}
        {busy && (
          <p role="status" className="text-sm text-muted-foreground">
            Generating {ACTIONS.find((item) => item.action === busy)?.label.toLowerCase()}…
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Dialog open={keywordsOpen} onOpenChange={setKeywordsOpen}>
          <DialogTrigger asChild>
            <Button type="button" variant="outline" size="sm">
              <Search /> Keywords
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-4xl">
            <DialogHeader>
              <DialogTitle>Keyword research</DialogTitle>
              <DialogDescription>
                Find a target keyword for this post. It is added to every AI prompt and can be reused as a hashtag.
              </DialogDescription>
            </DialogHeader>
            <KeywordResearch
              selected={keyword}
              onSelect={(next) => {
                onKeywordChange(next);
                if (next) setKeywordsOpen(false);
              }}
            />
          </DialogContent>
        </Dialog>
        {keyword && (
          <>
            <Badge variant="soft" className="max-w-full" title={`${keyword.country} · ${keyword.language}`}>
              <span className="truncate">Target keyword: {keyword.keyword}</span>
            </Badge>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Clear target keyword"
              onClick={() => onKeywordChange(null)}
            >
              <X /> Clear
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onApply({ hashtags: normalizeHashtags([keyword.keyword]) })}
            >
              Use as hashtag
            </Button>
          </>
        )}
      </div>

      {!text.trim() && (
        <p className="text-sm text-muted-foreground">Write a caption first to use AI.</p>
      )}
      {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
      {shortened && <p role="status" className="text-sm font-medium text-coral-700">{shortened}</p>}

      {suggestions.length > 0 && (
        <ul className="grid gap-3">
          {suggestions.map((suggestion) => (
            <li key={suggestion.id} className="grid gap-3 rounded-xl border border-border bg-card p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Badge variant="soft">{suggestion.label}</Badge>
                <div className="flex gap-2">
                  <Button type="button" size="sm" onClick={() => apply(suggestion)}>
                    <Check /> Apply
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => dismiss(suggestion.id)}>
                    <X /> Dismiss
                  </Button>
                </div>
              </div>
              <SuggestionPreview suggestion={suggestion} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
