import { z } from "zod";
import { getSessionUser, isBootstrapAdmin } from "@/lib/auth";
import { assistantInstructions, getBrandVoice } from "@/lib/assistant/brand-voice";
import {
  appendMessage,
  deleteMessage,
  ensureConversationSession,
  getConversation,
  messageByIdempotencyKey,
  setMessageRunId,
} from "@/lib/assistant/conversations";
import { normalizeHermesEvent } from "@/lib/assistant/events";
import { HermesError, runEvents, startRun } from "@/lib/assistant/hermes";
import { parseSseFrame, sseFrames } from "@/lib/assistant/sse";

const messageSchema = z.object({
  text: z.string().min(1).max(8000),
  idempotencyKey: z.uuid().optional(),
});
const idSchema = z.uuid();

const UNAVAILABLE = "The assistant is temporarily unavailable.";
const ALREADY_SENT = "This message was already sent.";
// A keyed row without a run id may still be starting its run; only a stale one is released.
const START_GRACE_MS = 2 * 60 * 1000;

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

/** Hermes errors carry the status to surface; anything else is a bad gateway. */
function errorStatus(error: unknown): number {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
}

/** Postgres unique violation, possibly wrapped in the driver's cause. */
function isUniqueViolation(error: unknown): boolean {
  const record = error as { code?: unknown; cause?: { code?: unknown } } | null;
  return record?.code === "23505" || record?.cause?.code === "23505";
}

/** Frees an idempotency key after a start failed; the original error still surfaces. */
async function releaseMessage(messageId: string): Promise<void> {
  try {
    await deleteMessage(messageId);
  } catch {
    console.error("Could not release the assistant message.");
  }
}

type RunStreamOptions = { conversationId: string; runId: string; signal: AbortSignal };

/**
 * Pipes the gateway's event stream to the browser as normalized UiEvents.
 * The final reply is persisted once, and the upstream body is cancelled when
 * the client goes away.
 */
function runStream(upstream: ReadableStream<Uint8Array>, { conversationId, runId, signal }: RunStreamOptions) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  let output = "";
  let terminal = false;

  async function emit(frame: string, controller: TransformStreamDefaultController<Uint8Array>): Promise<void> {
    if (terminal) return;
    const parsed = parseSseFrame(frame);
    if (!parsed) {
      // Keep idle streaming connections alive through the website proxy.
      if (frame.startsWith(":")) controller.enqueue(encoder.encode(": keepalive\n\n"));
      return;
    }
    const event = normalizeHermesEvent(parsed);
    if (!event) return;

    if (event.type === "text") output += event.text;
    if (event.type === "done") {
      terminal = true;
      // Only a completed run has a final answer; a failed, cancelled or
      // interrupted one leaves partial deltas that must not be persisted.
      if (event.status === "completed") {
        output = event.output ?? output;
        // Persist before telling the client the run is over so a reload sees the reply.
        try {
          await appendMessage({ conversationId, role: "assistant", content: output, runId });
        } catch {
          console.error("Could not save the assistant reply.");
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", message: "The assistant reply could not be saved. Try again." })}\n\n`));
          return;
        }
      }
    }
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
  }

  // The signal cancels the upstream body when the client disconnects; a cancelled
  // readable side propagates back through the pipe the same way.
  return upstream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      buffer = (buffer + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, "\n");
      const frames = sseFrames([buffer]);
      const boundary = buffer.lastIndexOf("\n\n");
      if (boundary !== -1) buffer = buffer.slice(boundary + 2);
      for (const frame of frames) await emit(frame, controller);
    },
    async flush(controller) {
      buffer = (buffer + decoder.decode()).replace(/\r\n/g, "\n");
      if (buffer.trim()) await emit(buffer, controller);
      if (!terminal) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", message: "The assistant response was interrupted. Try again." })}\n\n`));
      }
    },
  }), { signal });
}

/** Starts a run for a user message and streams the normalized reply. */
export async function POST(request: Request, context: RouteContext<"/api/assistant/conversations/[id]/messages">) {
  try {
    const user = await getSessionUser();
    if (!user) return json({ error: "Sign in to use the assistant." }, 401);
    if (!user.emailVerified || !await isBootstrapAdmin(user.id)) {
      return json({ error: "Administrator access is required." }, 403);
    }

    if (request.headers.get("origin") !== new URL(process.env.BETTER_AUTH_URL ?? request.url).origin) {
      return json({ error: "Send messages from the assistant page." }, 403);
    }
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return json({ error: "Send the message as JSON." }, 415);
    }

    const input = messageSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) return json({ error: "Enter a message of up to 8000 characters." }, 400);

    const { id } = await context.params;
    if (!idSchema.safeParse(id).success) return json({ error: "Conversation not found." }, 404);
    const conversation = await getConversation(id);
    if (!conversation) return json({ error: "Conversation not found." }, 404);

    const { text, idempotencyKey } = input.data;
    if (idempotencyKey) {
      const existing = await messageByIdempotencyKey(idempotencyKey);
      if (existing?.runId) return json({ error: ALREADY_SENT, runId: existing.runId }, 409);
      if (existing) {
        // A very recent row without a run id is an attempt whose startRun is still
        // in flight: replaying it must not start a second run or delete its message.
        const startedAt = existing.createdAt ? new Date(existing.createdAt).getTime() : Number.NaN;
        if (Number.isFinite(startedAt) && Date.now() - startedAt < START_GRACE_MS) {
          return json({ error: ALREADY_SENT, runId: null }, 409);
        }
        // Older than the grace period: a crashed attempt, so release it for the retry.
        await deleteMessage(existing.id);
      }
    }

    const sessionId = await ensureConversationSession(conversation);

    let message: { id: string };
    try {
      message = await appendMessage({
        conversationId: id,
        role: "user",
        content: text,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    } catch (error) {
      // A concurrent request may have won the key between the lookup and this insert.
      if (idempotencyKey && isUniqueViolation(error)) {
        const existing = await messageByIdempotencyKey(idempotencyKey);
        return json({ error: ALREADY_SENT, runId: existing?.runId ?? null }, 409);
      }
      throw error;
    }

    let runId: string;
    try {
      const today = new Date().toISOString().slice(0, 10);
      const instructions = assistantInstructions(await getBrandVoice(), today);
      ({ runId } = await startRun({
        input: text,
        sessionId,
        instructions,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      }));
      await setMessageRunId(message.id, runId);
    } catch (error) {
      // Do not leave the key pointing at a message that never got a run.
      await releaseMessage(message.id);
      throw error;
    }

    const upstream = await runEvents(runId, request.signal);
    if (!upstream.body) return json({ error: UNAVAILABLE }, 502);

    return new Response(runStream(upstream.body, { conversationId: id, runId, signal: request.signal }), {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
        // The chat needs the run id to call the stop and approval routes.
        "X-Run-Id": runId,
      },
    });
  } catch (error) {
    console.error("Assistant message failed.");
    return json({ error: error instanceof HermesError ? error.message : UNAVAILABLE }, errorStatus(error));
  }
}
