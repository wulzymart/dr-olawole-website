"use client";

import Link from "next/link";
import { Archive, Loader2, MessageSquarePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type ConversationSummary = { id: string; title: string };

const ASSISTANT_PATH = "/dashboard/assistant";

export function ConversationList({
  conversations,
  activeId,
  disabled = false,
  creating = false,
  pendingArchiveId = null,
  onNew,
  onArchive,
}: {
  conversations: ConversationSummary[];
  activeId: string | null;
  disabled?: boolean;
  creating?: boolean;
  pendingArchiveId?: string | null;
  onNew: () => void;
  onArchive: (id: string) => void;
}) {
  return (
    <div className="grid gap-3 rounded-2xl border border-border bg-card p-3">
      <Button type="button" className="w-full" onClick={onNew} disabled={disabled || creating}>
        {creating ? <Loader2 className="animate-spin" aria-hidden /> : <MessageSquarePlus aria-hidden />}
        New conversation
      </Button>

      {conversations.length === 0 ? (
        <p className="px-3 py-8 text-center text-sm text-muted-foreground">
          No conversations yet. Start one above.
        </p>
      ) : (
        <ul aria-label="Conversations" className="grid gap-1">
          {conversations.map((conversation) => {
            const active = conversation.id === activeId;
            const archiving = conversation.id === pendingArchiveId;
            return (
              <li key={conversation.id} className="flex items-center gap-1">
                <Link
                  href={`${ASSISTANT_PATH}?conversation=${conversation.id}`}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "min-w-0 flex-1 truncate rounded-xl px-3 py-2 text-sm font-semibold transition-colors",
                    active ? "bg-mint-100 text-pine-900" : "text-foreground hover:bg-mint-50",
                  )}
                >
                  {conversation.title}
                </Link>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="shrink-0 text-muted-foreground"
                  aria-label={`Archive ${conversation.title}`}
                  title="Archive conversation"
                  disabled={archiving}
                  onClick={() => onArchive(conversation.id)}
                >
                  {archiving ? <Loader2 className="animate-spin" aria-hidden /> : <Archive aria-hidden />}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
