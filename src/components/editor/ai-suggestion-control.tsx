"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { SuggestionTarget } from "@/lib/editorial/ai-suggestion";

type SuggestionState =
  | { status: "idle" | "pending" }
  | { status: "error"; message: string }
  | { status: "review"; text: string; target: SuggestionTarget; selectionVersion?: number };

export function AiSuggestionControl({ label, getTarget, invalidMessage, staleMessage, selectionVersion }: {
  label: string;
  getTarget: () => SuggestionTarget | null;
  invalidMessage: string;
  staleMessage: string;
  selectionVersion?: number;
}) {
  const [state, setState] = useState<SuggestionState>({ status: "idle" });

  const review = state.status === "review" && state.selectionVersion === selectionVersion ? state : null;
  const error = state.status === "error" ? state.message : state.status === "review" && !review ? staleMessage : null;

  async function request() {
    const target = getTarget();
    if (!target) {
      setState({ status: "error", message: invalidMessage });
      return;
    }
    setState({ status: "pending" });
    const unavailable = "Could not get a suggestion. Try again.";
    try {
      const response = await fetch("/api/editorial/suggestions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target.input),
      });
      const result = await response.json();
      if (!target.isCurrent()) {
        setState({ status: "error", message: staleMessage });
      } else if (response.ok && typeof result.suggestion === "string") {
        setState({ status: "review", text: result.suggestion, target, selectionVersion });
      } else {
        setState({ status: "error", message: typeof result.error === "string" ? result.error : unavailable });
      }
    } catch {
      setState({ status: "error", message: target.isCurrent() ? unavailable : staleMessage });
    }
  }

  return (
    <div className="grid gap-2">
      {!review && (
        <Button type="button" variant="outline" size="sm" className="justify-self-start" disabled={state.status === "pending"} onClick={() => void request()}>
          {label}
        </Button>
      )}
      {state.status === "pending" && <p role="status" className="text-sm text-muted-foreground">Requesting suggestion…</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {review && (
        <div className="grid gap-2 rounded-xl border border-input bg-card p-3">
          <p role="status" className="wrap-anywhere text-sm">{review.text}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => {
              const applied = review.target.apply(review.text);
              setState(applied ? { status: "idle" } : { status: "error", message: staleMessage });
            }}>
              Accept suggestion
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setState({ status: "idle" })}>
              Dismiss suggestion
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
