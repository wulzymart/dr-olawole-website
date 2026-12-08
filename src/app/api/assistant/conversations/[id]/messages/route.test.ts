import { afterEach, beforeEach, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getSessionUser: vi.fn(), isBootstrapAdmin: vi.fn() }));
vi.mock("@/lib/auth", () => auth);

const hermes = vi.hoisted(() => ({ startRun: vi.fn(), runEvents: vi.fn() }));
vi.mock("@/lib/assistant/hermes", () => hermes);

const conversations = vi.hoisted(() => ({
  getConversation: vi.fn(),
  appendMessage: vi.fn(),
  messageByIdempotencyKey: vi.fn(),
  setMessageRunId: vi.fn(),
  deleteMessage: vi.fn(),
}));
vi.mock("@/lib/assistant/conversations", () => conversations);

const voice = vi.hoisted(() => ({ getBrandVoice: vi.fn(), assistantInstructions: vi.fn() }));
vi.mock("@/lib/assistant/brand-voice", () => voice);

const origin = "http://x";
const conversationId = "0b6a6f4e-6f0f-4f4a-9d9e-2f4c7d1a8b3c";
const idempotencyKey = "6f1d2c3b-4a5e-4f6a-8b7c-9d0e1f2a3b4c";
const context = { params: Promise.resolve({ id: conversationId }) };

function request(
  body: unknown,
  options: { from?: string | null; contentType?: string; signal?: AbortSignal } = {},
) {
  const { from = origin, contentType = "application/json", signal } = options;
  const headers = new Headers({ "content-type": contentType });
  if (from !== null) headers.set("origin", from);
  return new Request(`${origin}/api/assistant/conversations/${conversationId}/messages`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  });
}

function upstream(frames: string[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
}

beforeEach(() => {
  auth.getSessionUser.mockResolvedValue({ id: "u1", emailVerified: true });
  auth.isBootstrapAdmin.mockResolvedValue(true);
  conversations.getConversation.mockResolvedValue({ id: conversationId, hermes_session_id: "hs1" });
  conversations.messageByIdempotencyKey.mockResolvedValue(null);
  conversations.appendMessage.mockResolvedValue({ id: "m1" });
  conversations.setMessageRunId.mockResolvedValue(undefined);
  conversations.deleteMessage.mockResolvedValue(undefined);
  hermes.startRun.mockResolvedValue({ runId: "r1" });
  voice.getBrandVoice.mockResolvedValue("Warm and direct.");
  voice.assistantInstructions.mockReturnValue("INSTRUCTIONS");
  vi.stubEnv("BETTER_AUTH_URL", origin);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("requires a signed-in, verified bootstrap administrator", async () => {
  const { POST } = await import("./route");
  auth.getSessionUser.mockResolvedValueOnce(null);
  expect((await POST(request({ text: "Hello" }), context)).status).toBe(401);
  auth.getSessionUser.mockResolvedValueOnce({ id: "u1", emailVerified: false });
  auth.isBootstrapAdmin.mockResolvedValueOnce(false);
  expect((await POST(request({ text: "Hello" }), context)).status).toBe(403);
  expect(hermes.startRun).not.toHaveBeenCalled();
});

it("returns 404 for an unknown conversation or one without a Hermes session", async () => {
  const { POST } = await import("./route");
  conversations.getConversation.mockResolvedValueOnce(null);
  expect((await POST(request({ text: "Hello" }), context)).status).toBe(404);
  conversations.getConversation.mockResolvedValueOnce({ id: conversationId, hermes_session_id: null });
  expect((await POST(request({ text: "Hello" }), context)).status).toBe(404);
  expect(hermes.startRun).not.toHaveBeenCalled();
});

it("streams normalized events and persists the reply", async () => {
  const { POST } = await import("./route");
  hermes.runEvents.mockResolvedValue(new Response(upstream([
    'event: message.delta\ndata: {"text":"Hel"}\n\n',
    'event: message.delta\ndata: {"text":"lo"}\n\n',
    'event: run.completed\ndata: {"status":"completed","output":"Hello"}\n\n',
  ])));

  const response = await POST(request({ text: "Hello", idempotencyKey }), context);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-accel-buffering")).toBe("no");
  expect(response.headers.get("x-run-id")).toBe("r1");
  expect(await response.text()).toBe(
    'data: {"type":"text","text":"Hel"}\n\n'
    + 'data: {"type":"text","text":"lo"}\n\n'
    + 'data: {"type":"done","status":"completed","output":"Hello"}\n\n',
  );

  expect(voice.assistantInstructions).toHaveBeenCalledWith("Warm and direct.", expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
  expect(hermes.startRun).toHaveBeenCalledWith({
    input: "Hello",
    sessionId: "hs1",
    instructions: "INSTRUCTIONS",
    idempotencyKey,
  });
  expect(hermes.runEvents).toHaveBeenCalledWith("r1", expect.any(AbortSignal));
  expect(conversations.appendMessage).toHaveBeenNthCalledWith(1, {
    conversationId,
    role: "user",
    content: "Hello",
    idempotencyKey,
  });
  expect(conversations.setMessageRunId).toHaveBeenCalledWith("m1", "r1");
  expect(conversations.appendMessage).toHaveBeenNthCalledWith(2, {
    conversationId,
    role: "assistant",
    content: "Hello",
    runId: "r1",
  });
});

it("does not persist partial text when the stream closes without a terminal event", async () => {
  const { POST } = await import("./route");
  hermes.runEvents.mockResolvedValue(new Response(upstream([
    'event: message.delta\ndata: {"text":"Par"}\n\n',
    'event: message.delta\ndata: {"text":"tial"}\n\n',
  ])));

  const response = await POST(request({ text: "Hello" }), context);
  expect(await response.text()).toBe(
    'data: {"type":"text","text":"Par"}\n\ndata: {"type":"text","text":"tial"}\n\n',
  );
  expect(conversations.appendMessage).toHaveBeenCalledTimes(1);
  expect(conversations.appendMessage).toHaveBeenCalledWith({
    conversationId,
    role: "user",
    content: "Hello",
  });
});

it("does not persist partial text when the run is cancelled", async () => {
  const { POST } = await import("./route");
  hermes.runEvents.mockResolvedValue(new Response(upstream([
    'event: message.delta\ndata: {"text":"Par"}\n\n',
    'event: run.cancelled\ndata: {"status":"cancelled"}\n\n',
  ])));

  const response = await POST(request({ text: "Hello" }), context);
  await response.text();
  expect(conversations.appendMessage).toHaveBeenCalledTimes(1);
  expect(conversations.appendMessage).toHaveBeenCalledWith(expect.objectContaining({ role: "user" }));
});

it("returns 409 with the existing run for a repeated idempotency key", async () => {
  const { POST } = await import("./route");
  conversations.messageByIdempotencyKey.mockResolvedValueOnce({ id: "m0", conversationId, runId: "r0" });
  const response = await POST(request({ text: "Hello", idempotencyKey }), context);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "This message was already sent.", runId: "r0" });
  expect(conversations.appendMessage).not.toHaveBeenCalled();
  expect(hermes.startRun).not.toHaveBeenCalled();
});

it("releases the idempotency key when the run cannot start, so a retry proceeds", async () => {
  const { POST } = await import("./route");
  hermes.runEvents.mockResolvedValue(new Response(upstream([])));
  hermes.startRun.mockRejectedValueOnce(Object.assign(new Error("raw gateway detail"), { status: 502 }));

  const first = await POST(request({ text: "Hello", idempotencyKey }), context);
  expect(first.status).toBe(502);
  expect(conversations.deleteMessage).toHaveBeenCalledWith("m1");

  const second = await POST(request({ text: "Hello", idempotencyKey }), context);
  expect(second.status).toBe(200);
  expect(hermes.startRun).toHaveBeenCalledTimes(2);
  await second.text();
});

it("clears a crashed attempt that never stored a run id", async () => {
  const { POST } = await import("./route");
  conversations.messageByIdempotencyKey.mockResolvedValueOnce({
    id: "m0",
    conversationId,
    runId: null,
    createdAt: new Date(Date.now() - 3 * 60 * 1000).toISOString(),
  });
  hermes.runEvents.mockResolvedValue(new Response(upstream([])));

  const response = await POST(request({ text: "Hello", idempotencyKey }), context);
  expect(response.status).toBe(200);
  expect(conversations.deleteMessage).toHaveBeenCalledWith("m0");
  expect(hermes.startRun).toHaveBeenCalledTimes(1);
  await response.text();
});

it("keeps a keyed message whose run may still be starting", async () => {
  const { POST } = await import("./route");
  conversations.messageByIdempotencyKey.mockResolvedValueOnce({
    id: "m0",
    conversationId,
    runId: null,
    createdAt: new Date().toISOString(),
  });

  const response = await POST(request({ text: "Hello", idempotencyKey }), context);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "This message was already sent.", runId: null });
  expect(conversations.deleteMessage).not.toHaveBeenCalled();
  expect(hermes.startRun).not.toHaveBeenCalled();
});

it("returns 409 when a concurrent insert wins the idempotency key", async () => {
  const { POST } = await import("./route");
  conversations.appendMessage.mockRejectedValueOnce(Object.assign(new Error("duplicate key"), { code: "23505" }));
  conversations.messageByIdempotencyKey
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ id: "m0", conversationId, runId: "r0" });

  const response = await POST(request({ text: "Hello", idempotencyKey }), context);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "This message was already sent.", runId: "r0" });
  expect(hermes.startRun).not.toHaveBeenCalled();
});

it("rejects malformed text and keys, other origins and non-JSON requests", async () => {
  const { POST } = await import("./route");
  expect((await POST(request({ text: "" }), context)).status).toBe(400);
  expect((await POST(request({ text: "x".repeat(8001) }), context)).status).toBe(400);
  expect((await POST(request({ text: "Hello", idempotencyKey: "not-a-uuid" }), context)).status).toBe(400);
  expect((await POST(request({ text: "Hello" }, { from: "https://other.example" }), context)).status).toBe(403);
  expect((await POST(request({ text: "Hello" }, { contentType: "text/plain" }), context)).status).toBe(415);
  expect(hermes.startRun).not.toHaveBeenCalled();
});

it("maps a start failure to a generic error", async () => {
  const { POST } = await import("./route");
  hermes.startRun.mockRejectedValueOnce(Object.assign(new Error("raw gateway detail"), { status: 502 }));
  const response = await POST(request({ text: "Hello" }), context);
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: "The assistant is temporarily unavailable." });
});

it("cancels the upstream when the client disconnects", async () => {
  const { POST } = await import("./route");
  const cancel = vi.fn();
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('event: message.delta\ndata: {"text":"Hi"}\n\n'));
    },
    cancel,
  });
  hermes.runEvents.mockResolvedValue(new Response(stream));

  const abort = new AbortController();
  const response = await POST(request({ text: "Hello" }, { signal: abort.signal }), context);
  const reader = response.body!.getReader();
  await reader.read();
  abort.abort();
  await reader.cancel();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(cancel).toHaveBeenCalled();
});
