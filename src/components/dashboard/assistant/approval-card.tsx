"use client";

import { useState } from "react";
import { Check, Loader2, ShieldAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";

export type ApprovalChoice = "once" | "deny";

/**
 * An explicit yes/no card for a tool call the gateway gated. It never decides on
 * its own: both buttons are deliberate, the card is busy while the decision is
 * in flight, and a failed decision shows the error and re-enables the buttons.
 */
export function ApprovalCard({ runId, requestId, prompt, onDecide }: {
  runId: string;
  requestId: string;
  prompt: string;
  onDecide: (choice: ApprovalChoice) => Promise<void>;
}) {
  const [busy, setBusy] = useState<ApprovalChoice | null>(null);
  const [resolved, setResolved] = useState<ApprovalChoice | null>(null);
  const [error, setError] = useState<string | null>(null);

  const headingId = `approval-${runId}-${requestId}`;

  async function decide(choice: ApprovalChoice) {
    if (busy !== null || resolved !== null) return;
    setBusy(choice);
    setError(null);
    try {
      await onDecide(choice);
      setResolved(choice);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The decision could not be sent. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      aria-labelledby={headingId}
      aria-busy={busy !== null}
      className="w-full max-w-[85%] min-w-0 rounded-2xl border border-coral-400 bg-cream p-4 text-pine-900 shadow-soft"
    >
      <p id={headingId} className="flex items-center gap-2 text-sm font-semibold">
        <ShieldAlert className="size-4 shrink-0 text-coral-700" aria-hidden />
        Approval needed
      </p>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm">
        {prompt || "The assistant wants to run a tool and needs your permission."}
      </p>

      {error && (
        <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-900">
          {error}
        </p>
      )}

      {resolved ? (
        <p className="mt-3 flex items-center gap-2 text-sm font-medium text-pine-700">
          {resolved === "once" ? <Check className="size-4" aria-hidden /> : <X className="size-4" aria-hidden />}
          {resolved === "once" ? "Allowed once." : "Denied."}
        </p>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={() => void decide("once")} disabled={busy !== null}>
            {busy === "once" ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
            Allow once
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void decide("deny")}
            disabled={busy !== null}
          >
            {busy === "deny" ? <Loader2 className="animate-spin" aria-hidden /> : <X aria-hidden />}
            Deny
          </Button>
          <p className="text-xs text-muted-foreground">The assistant is paused until you decide.</p>
        </div>
      )}
    </section>
  );
}
