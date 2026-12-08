"use client";

import { useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Bot, PlugZap, Send } from "lucide-react";
import { archiveConversationAction } from "@/app/dashboard/assistant/actions";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ConversationList, type ConversationSummary } from "./conversation-list";

export type AssistantHealth = "ok" | "unreachable" | "unauthorized";

export type AssistantMessageSummary = { id: string; role: string; content: string };

export type InitialConversation = {
  id: string;
  title: string;
  messages: AssistantMessageSummary[];
} | null;

const ASSISTANT_PATH = "/dashboard/assistant";
const DEVELOPER_PATH = "/dashboard/social/developer";

const ROLE_LABELS: Record<string, string> = {
  user: "You",
  assistant: "Assistant",
  system: "System",
  tool: "Tool",
};

function Code({ children }: { children: ReactNode }) {
  return <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.85em]">{children}</code>;
}

const SETUP_STEPS: { title: string; body: ReactNode }[] = [
  {
    title: "Run the gateway",
    body: (
      <>
        Start Hermes&apos; API server with <Code>hermes gateway</Code>. It listens on{" "}
        <Code>http://127.0.0.1:8642</Code> by default.
      </>
    ),
  },
  {
    title: "Save the API key",
    body: (
      <>
        Add the gateway API key on the Developer page. The studio keeps it on the server and never
        sends it to the browser.
      </>
    ),
  },
  {
    title: "Register the studio",
    body: (
      <>
        Add <Code>/api/mcp</Code> to Hermes as a remote MCP server so the assistant can use your
        studio tools. The full URL is on the Developer page.
      </>
    ),
  },
];

function SetupCard({ health }: { health: Exclude<AssistantHealth, "ok"> }) {
  return (
    <Card className="grid min-h-[70vh] content-center gap-6 p-6 sm:p-10">
      <div className="flex items-start gap-4">
        <span className="grid size-12 shrink-0 place-items-center rounded-full bg-coral-400/25 text-coral-700">
          <PlugZap className="size-6" aria-hidden />
        </span>
        <div>
          <h2 className="font-display text-2xl font-semibold">Set up the assistant</h2>
          <p className="mt-1 text-muted-foreground">
            {health === "unauthorized"
              ? "The Hermes gateway has no valid API key yet."
              : "The Hermes gateway is not reachable right now."}
          </p>
        </div>
      </div>

      <ol className="grid gap-5">
        {SETUP_STEPS.map((step, index) => (
          <li key={step.title} className="flex gap-4">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-pine-900 text-sm font-semibold text-cream">
              {index + 1}
            </span>
            <div>
              <p className="font-semibold">{step.title}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>

      <div>
        <Button asChild>
          <Link href={DEVELOPER_PATH}>
            Open the Developer page <ArrowRight aria-hidden />
          </Link>
        </Button>
      </div>
    </Card>
  );
}

function MessageBubble({ message }: { message: AssistantMessageSummary }) {
  const fromUser = message.role === "user";
  const fromMachine = message.role === "tool" || message.role === "system";
  return (
    <li className={cn("flex", fromUser ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-4 py-3",
          fromUser ? "bg-pine-900 text-cream" : "bg-mint-50 text-pine-900",
          fromMachine && "bg-muted font-mono text-xs text-muted-foreground",
        )}
      >
        {fromMachine && (
          <p className="mb-1 text-[0.7rem] font-semibold uppercase tracking-[0.12em] opacity-70">
            {ROLE_LABELS[message.role] ?? message.role}
          </p>
        )}
        {message.content || <span className="italic opacity-60">No content</span>}
      </div>
    </li>
  );
}

function ChatArea({ initial }: { initial: InitialConversation }) {
  if (!initial) {
    return (
      <Card className="grid min-h-[70vh] place-items-center p-8 text-center">
        <div className="max-w-sm">
          <span className="mx-auto grid size-12 place-items-center rounded-full bg-mint-100 text-pine-900">
            <Bot className="size-6" aria-hidden />
          </span>
          <h2 className="mt-4 font-display text-2xl font-semibold">How can I help?</h2>
          <p className="mt-1 text-muted-foreground">
            Start a conversation from the list, or open one that is already going.
          </p>
        </div>
      </Card>
    );
  }

  return (
    <Card className="flex min-h-[70vh] flex-col overflow-hidden">
      <header className="border-b border-border px-5 py-4">
        <h2 className="truncate font-display text-xl font-semibold">{initial.title}</h2>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
        {initial.messages.length === 0 ? (
          <p className="py-16 text-center text-muted-foreground">This conversation is empty.</p>
        ) : (
          <ol aria-label="Conversation transcript" className="grid gap-4">
            {initial.messages.map((message) => (
              <MessageBubble key={message.id} message={message} />
            ))}
          </ol>
        )}
      </div>

      <div className="border-t border-border p-4">
        <Textarea
          rows={3}
          disabled
          aria-label="Message the assistant"
          placeholder="Ask the assistant to draft, plan or schedule something..."
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">Sending messages is not available yet.</p>
          <Button type="button" size="sm" disabled>
            <Send aria-hidden /> Send
          </Button>
        </div>
      </div>
    </Card>
  );
}

type NewConversationResponse = { id?: string; error?: string };

export function AssistantShell({
  conversations,
  initial,
  health,
}: {
  conversations: ConversationSummary[];
  initial: InitialConversation;
  health: AssistantHealth;
}) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [pendingArchiveId, setPendingArchiveId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  async function startConversation() {
    setError(null);
    setCreating(true);
    try {
      const response = await fetch("/api/assistant/conversations", { method: "POST" });
      const body = (await response.json().catch(() => null)) as NewConversationResponse | null;
      if (!response.ok || !body?.id) {
        setError(body?.error ?? "Could not start a conversation. Try again.");
        return;
      }
      router.push(`${ASSISTANT_PATH}?conversation=${body.id}`);
    } catch {
      setError("Could not start a conversation. Check your connection and try again.");
    } finally {
      setCreating(false);
    }
  }

  function archive(id: string) {
    setError(null);
    setPendingArchiveId(id);
    startTransition(async () => {
      try {
        const result = await archiveConversationAction(id);
        if (!result.ok) {
          setError(result.error ?? "Could not archive the conversation. Try again.");
          return;
        }
        if (initial?.id === id) router.replace(ASSISTANT_PATH);
        else router.refresh();
      } catch {
        setError("Could not archive the conversation. Try again.");
      } finally {
        setPendingArchiveId(null);
      }
    });
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
      <ConversationList
        conversations={conversations}
        activeId={initial?.id ?? null}
        disabled={health !== "ok"}
        creating={creating}
        pendingArchiveId={pendingArchiveId}
        onNew={startConversation}
        onArchive={archive}
      />
      <div className="grid min-w-0 gap-3">
        {error ? (
          <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm font-medium text-red-900">
            {error}
          </p>
        ) : null}
        {health === "ok" ? <ChatArea initial={initial} /> : <SetupCard health={health} />}
      </div>
    </div>
  );
}
