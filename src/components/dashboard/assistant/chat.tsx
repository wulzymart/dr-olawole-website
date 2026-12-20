"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, PenLine, Send, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { UiEvent } from "@/lib/assistant/events";
import { postStop, RunControl } from "@/lib/assistant/run-control";
import { parseSseFrame } from "@/lib/assistant/sse";
import { cn } from "@/lib/utils";
import { ApprovalCard, type ApprovalChoice } from "./approval-card";
import { composerHref } from "./composer";
import { QuickActions } from "./quick-actions";
import { ToolProgress, type ToolProgressData } from "./tool-progress";

/** A tool row persisted with a message (`assistant_messages.parts`). */
export type ToolPart = ToolProgressData & { type: "tool" };

/** One persisted message rendered in the transcript. */
export type ChatMessage = {
  id: string;
  role: string;
  content: string;
  parts?: ToolPart[];
};

type ToolRow = ToolProgressData & { key: string };

/** An approval request tied to the run that asked for it. */
type ApprovalRequest = Extract<UiEvent, { type: "approval" }> & { runId: string };

type StreamState = {
  /** Id of the last persisted message when the run started; a reload moves past it. */
  baseId: string | null;
  userText: string;
  text: string;
  interim: string | null;
  tools: ToolRow[];
  /** The latest approval request of the run; a new one replaces it. */
  approval: ApprovalRequest | null;
  error: string | null;
  done: boolean;
};

const MAX_MESSAGE = 8000;
const NEAR_BOTTOM = 72;

const ROLE_LABELS: Record<string, string> = {
  user: "You",
  assistant: "Assistant",
  system: "System",
  tool: "Tool",
};

function emptyStream(baseId: string | null, userText: string): StreamState {
  return { baseId, userText, text: "", interim: null, tools: [], approval: null, error: null, done: false };
}

/** Folds a tool event into the rows: a completion updates its running row, otherwise it appends. */
function mergeTool(rows: ToolRow[], event: Extract<UiEvent, { type: "tool" }>, key: string): ToolRow[] {
  const data: ToolProgressData = {
    tool: event.tool,
    phase: event.phase,
    ...(event.preview === undefined ? {} : { preview: event.preview }),
    ...(event.error ? { error: true } : {}),
  };

  if (event.phase === "completed") {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (row.tool === event.tool && row.phase === "started") {
        const next = rows.slice();
        next[index] = { ...row, ...data };
        return next;
      }
    }
  }

  return [...rows, { key, ...data }];
}

function MessageBubble({ message }: { message: ChatMessage }) {
  const fromUser = message.role === "user";
  const fromMachine = message.role === "tool" || message.role === "system";
  const tools = (message.parts ?? []).filter((part) => part.type === "tool");

  return (
    <li className={cn("flex", fromUser ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] min-w-0 whitespace-pre-wrap break-words rounded-2xl px-4 py-3",
          fromUser ? "bg-pine-900 text-cream" : "bg-mint-50 text-pine-900",
          fromMachine && "bg-muted font-mono text-xs text-muted-foreground",
        )}
      >
        {fromMachine && (
          <p className="mb-1 text-[0.7rem] font-semibold uppercase tracking-[0.12em] opacity-70">
            {ROLE_LABELS[message.role] ?? message.role}
          </p>
        )}
        {tools.length > 0 && (
          <ul aria-label="Tool activity" className="mb-2 grid gap-1.5 font-sans text-xs">
            {tools.map((part, index) => (
              <ToolProgress
                key={`${part.tool}-${index}`}
                tool={part.tool}
                phase={part.phase}
                preview={part.preview}
                error={part.error}
              />
            ))}
          </ul>
        )}
        {message.content || (tools.length === 0 && <span className="italic opacity-60">No content</span>)}
        {message.role === "assistant" && message.content && (
          <div className="mt-2">
            <Button asChild variant="ghost" size="sm" className="-ml-2 text-pine-700">
              <Link href={composerHref(message.content)}>
                <PenLine aria-hidden /> Send to composer
              </Link>
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}

function StreamBubble({ stream }: { stream: StreamState }) {
  const thinking = !stream.done && !stream.approval && !stream.text && !stream.interim
    && stream.tools.length === 0 && !stream.error;

  return (
    <li className="flex justify-start">
      <div className="max-w-[85%] min-w-0 rounded-2xl bg-mint-50 px-4 py-3 text-pine-900">
        {stream.tools.length > 0 && (
          <ul aria-label="Tool activity" className="mb-2 grid gap-1.5">
            {stream.tools.map((tool) => (
              <ToolProgress
                key={tool.key}
                tool={tool.tool}
                phase={tool.phase}
                preview={tool.preview}
                error={tool.error}
              />
            ))}
          </ul>
        )}
        {stream.interim && (
          <p className="text-xs italic text-muted-foreground">{stream.interim}</p>
        )}
        {stream.text && <p className="whitespace-pre-wrap break-words">{stream.text}</p>}
        {stream.error && <p className="mt-1 text-sm text-red-900">{stream.error}</p>}
        {thinking && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Thinking...
          </p>
        )}
      </div>
    </li>
  );
}

export function Chat({ conversationId, messages }: {
  conversationId: string;
  messages: ChatMessage[];
}) {
  const router = useRouter();
  const [draft, setDraft] = useState("");
  const [stream, setStream] = useState<StreamState | null>(null);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const runIdRef = useRef<string | null>(null);
  const controlRef = useRef<RunControl | null>(null);
  const retryRef = useRef<{ key: string; text: string } | null>(null);

  function control(): RunControl {
    controlRef.current ??= new RunControl();
    return controlRef.current;
  }

  // A reload has landed when the last persisted message is no longer the one the
  // run started after; the local rows are then covered by server data. While the
  // run is still streaming the rows stay visible even if an unrelated refresh lands.
  const lastMessageId = messages.length > 0 ? messages[messages.length - 1].id : null;
  const visible = stream && (!stream.done || lastMessageId === stream.baseId) ? stream : null;

  // Follow the stream only while the reader is already at the bottom.
  useEffect(() => {
    if (!nearBottom.current) return;
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages, stream]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const controller = abortRef.current;
      if (!controller) return;
      const runId = runIdRef.current;
      if (runId) {
        // Best effort: a keepalive request can outlive the page and stop the run.
        void postStop(runId, true).catch(() => {});
        controller.abort();
      }
      // Without a run id the request is left to finish: send() stops the run as
      // soon as the headers arrive, otherwise the server drains it.
    };
  }, []);

  function handleScroll() {
    const element = scrollRef.current;
    if (!element) return;
    nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM;
  }

  /** Applies one UiEvent to the stream bubble; returns true when the stream is finished. */
  function apply(event: UiEvent): boolean {
    switch (event.type) {
      case "text":
        setStream((current) => current && { ...current, text: current.text + event.text });
        return false;
      case "interim":
        setStream((current) => current && { ...current, interim: event.text });
        return false;
      case "tool": {
        const key = crypto.randomUUID();
        setStream((current) => current && { ...current, tools: mergeTool(current.tools, event, key) });
        return false;
      }
      case "approval": {
        const runId = runIdRef.current;
        if (!runId) return false;
        setStream((current) => current && { ...current, approval: { ...event, runId } });
        return false;
      }
      case "done":
        setStream((current) => current && {
          ...current,
          text: event.output ?? current.text,
          interim: null,
          approval: null,
          done: true,
        });
        if (event.status === "failed") setError("The assistant run failed. Try again.");
        if (event.status === "interrupted") setError("The assistant response was interrupted. Try again.");
        return true;
      case "error":
        setError(event.message);
        setStream((current) => current && { ...current, error: event.message, approval: null, done: true });
        return true;
      default:
        return false;
    }
  }

  /** Reads the route's `data: <JSON UiEvent>` frames until done, close or abort. */
  async function readStream(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finished = false;

    function handle(frame: string) {
      const parsed = parseSseFrame(frame);
      if (!parsed || typeof parsed.data !== "object" || parsed.data === null) return;
      finished = apply(parsed.data as UiEvent);
    }

    try {
      while (!finished) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1 && !finished) {
          handle(buffer.slice(0, boundary));
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf("\n\n");
        }
      }
      if (!finished) {
        buffer = (buffer + decoder.decode()).replace(/\r\n/g, "\n");
        if (buffer.trim()) handle(buffer);
      }
    } finally {
      if (finished) await reader.cancel().catch(() => {});
      else reader.releaseLock();
    }
  }

  async function send(override?: string) {
    const text = (override ?? draft).trim();
    if (!text || inFlight.current) return;
    inFlight.current = true;

    setError(null);
    if (override === undefined) setDraft("");
    setStream(emptyStream(lastMessageId, text));
    setSending(true);
    nearBottom.current = true;

    // A resend of the restored draft reuses its key: the first attempt may still
    // be starting the run, and a fresh key would start a second one.
    const retry = override === undefined && retryRef.current?.text === text ? retryRef.current : null;
    const idempotencyKey = retry?.key ?? crypto.randomUUID();

    const controller = new AbortController();
    abortRef.current = controller;
    runIdRef.current = null;
    control().reset();
    setRunId(null);
    let persisted = false;

    try {
      const response = await fetch(`/api/assistant/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, idempotencyKey }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? "The assistant could not answer. Try again.");
      }
      persisted = true;
      retryRef.current = null;

      const id = response.headers.get("X-Run-Id");
      if (id) {
        runIdRef.current = id;
        setRunId(id);
        const stopNow = control().attach(id);
        if (!mounted.current) {
          void postStop(id, true).catch(() => {});
          controller.abort();
        } else if (stopNow) {
          // Stop was pressed before the headers arrived; stop the run now.
          try {
            const stopped = await postStop(stopNow);
            if (!stopped.ok) setError("The run could not be stopped. It may have already finished.");
          } catch {
            setError("The run could not be stopped. Check your connection and try again.");
          }
          controller.abort();
        }
      }

      if (!response.body) throw new Error("The assistant returned an empty response.");
      await readStream(response.body);
      if (!mounted.current) return;
      setStream((current) => current && { ...current, done: true, approval: null });
      router.refresh();
    } catch (reason) {
      if (!mounted.current) return;
      if (controller.signal.aborted) {
        // Stopped by the user: the partial reply is not persisted.
        setStream((current) => current && { ...current, done: true, approval: null });
        router.refresh();
      } else {
        setError(reason instanceof Error ? reason.message : "The assistant is unavailable. Try again.");
        setStream(null);
        if (!persisted) {
          setDraft((current) => current || text);
          retryRef.current = { key: idempotencyKey, text };
        } else {
          router.refresh();
        }
      }
    } finally {
      abortRef.current = null;
      runIdRef.current = null;
      control().reset();
      inFlight.current = false;
      if (mounted.current) {
        setRunId(null);
        setSending(false);
        setStopping(false);
      }
    }
  }

  async function stop() {
    if (!sending || stopping) return;
    setStopping(true);

    const runId = control().requestStop();
    if (!runId) {
      // The headers have not arrived yet; send() fires the stop as soon as they do.
      return;
    }

    try {
      const response = await postStop(runId);
      if (!response.ok) setError("The run could not be stopped. It may have already finished.");
    } catch {
      setError("The run could not be stopped. Check your connection and try again.");
    }

    abortRef.current?.abort();
    if (mounted.current) setStopping(false);
  }

  /** Sends one explicit approval decision; a failure rejects so the card can re-enable. */
  async function decide(approval: ApprovalRequest, choice: ApprovalChoice): Promise<void> {
    let response: Response;
    try {
      response = await fetch(`/api/assistant/runs/${encodeURIComponent(approval.runId)}/approval`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: approval.requestId,
          executionGeneration: approval.executionGeneration,
          choice,
        }),
      });
    } catch {
      throw new Error("The decision could not be sent. Check your connection and try again.");
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ?? "The decision could not be sent. Try again.");
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    if (sending) return;
    event.preventDefault();
    void send();
  }

  const empty = messages.length === 0 && !visible;
  // The latest approval of the run; the card is replaced when a new request arrives.
  const approval = visible?.approval ?? null;

  return (
    <>
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-5 py-6"
      >
        {empty ? (
          <p className="py-16 text-center text-muted-foreground">
            This conversation is empty. Send a message to get started.
          </p>
        ) : (
          <ol aria-label="Conversation transcript" className="grid gap-4">
            {messages.map((message) => <MessageBubble key={message.id} message={message} />)}
            {visible && (
              <>
                <MessageBubble
                  message={{ id: "pending-user", role: "user", content: visible.userText }}
                />
                <StreamBubble stream={visible} />
                {approval && (
                  <li className="flex justify-start">
                    <ApprovalCard
                      key={approval.requestId}
                      runId={approval.runId}
                      requestId={approval.requestId}
                      prompt={approval.prompt}
                      onDecide={(choice) => decide(approval, choice)}
                    />
                  </li>
                )}
              </>
            )}
          </ol>
        )}
      </div>

      <form
        className="border-t border-border p-4"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {error && (
          <p role="alert" className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-900">
            {error}
          </p>
        )}
        <QuickActions onSelect={(prompt) => void send(prompt)} disabled={sending} />
        <Textarea
          rows={3}
          value={draft}
          onChange={(event) => {
            const value = event.target.value;
            setDraft(value);
            if (retryRef.current && value !== retryRef.current.text) retryRef.current = null;
          }}
          onKeyDown={handleKeyDown}
          maxLength={MAX_MESSAGE}
          aria-label="Message the assistant"
          placeholder="Ask the assistant to draft, plan or schedule something..."
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">Enter to send, Shift+Enter for a new line.</p>
          <div className="flex items-center gap-2">
            {sending && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void stop()}
                disabled={stopping}
                title={runId ? undefined : "Stops the run as soon as it starts"}
              >
                {stopping
                  ? <Loader2 className="animate-spin" aria-hidden />
                  : <Square aria-hidden />}
                Stop
              </Button>
            )}
            <Button type="submit" size="sm" disabled={sending || !draft.trim()}>
              <Send aria-hidden /> Send
            </Button>
          </div>
        </div>
      </form>
    </>
  );
}
