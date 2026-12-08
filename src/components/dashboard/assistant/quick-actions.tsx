"use client";

import { QUICK_ACTIONS, quickActionPrompt } from "@/lib/assistant/quick-actions";
import { Button } from "@/components/ui/button";

/** Starter prompts that send their text as the next chat message. */
export function QuickActions({
  onSelect,
  disabled = false,
}: {
  onSelect: (prompt: string) => void;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label="Quick actions" className="mb-2 flex flex-wrap gap-2">
      {QUICK_ACTIONS.map((action) => (
        <Button
          key={action.id}
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => onSelect(quickActionPrompt(action.id))}
        >
          {action.label}
        </Button>
      ))}
    </div>
  );
}
