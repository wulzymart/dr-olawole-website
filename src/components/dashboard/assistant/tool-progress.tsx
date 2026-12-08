import { Check, Loader2, Wrench, X } from "lucide-react";
import { cn } from "@/lib/utils";

/** One tool call shown while the assistant works, live or from a persisted message part. */
export type ToolProgressData = {
  tool: string;
  phase: "started" | "completed";
  preview?: string;
  error?: boolean;
};

const STATUS_LABELS = {
  running: "Running",
  done: "Done",
  failed: "Failed",
} as const;

/** A single tool activity row. Render it inside a list (`<ul>`). */
export function ToolProgress({ tool, phase, preview, error = false }: ToolProgressData) {
  const running = phase === "started";
  const status = running ? "running" : error ? "failed" : "done";

  return (
    <li className="flex min-w-0 items-start gap-2 rounded-lg border border-border/70 bg-white/70 px-2.5 py-1.5 text-xs">
      <span
        className={cn(
          "mt-0.5 shrink-0",
          running ? "text-coral-700" : error ? "text-red-700" : "text-pine-700",
        )}
        aria-hidden
      >
        {running ? (
          <Loader2 className="size-3.5 animate-spin" />
        ) : error ? (
          <X className="size-3.5" />
        ) : (
          <Check className="size-3.5" />
        )}
      </span>
      <Wrench className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0">
        <span className="font-mono font-semibold text-pine-900">{tool}</span>
        {preview ? (
          <span className="ml-2 break-words text-muted-foreground">{preview}</span>
        ) : null}
      </span>
      <span className="ml-auto shrink-0 text-[0.65rem] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
        {STATUS_LABELS[status]}
      </span>
    </li>
  );
}
