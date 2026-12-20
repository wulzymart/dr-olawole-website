import { expect, it } from "vitest";
import { normalizeHermesEvent } from "./events";

it("normalizes the events the UI renders", () => {
  expect(normalizeHermesEvent({ event: "message.delta", data: { text: "Hi" } })).toEqual({ type: "text", text: "Hi" });
  expect(normalizeHermesEvent({ event: "message.interim", data: { text: "checking" } })).toEqual({ type: "interim", text: "checking" });
  expect(normalizeHermesEvent({ event: "tool.started", data: { tool: "terminal", preview: "ls" } }))
    .toEqual({ type: "tool", phase: "started", tool: "terminal", preview: "ls" });
  expect(normalizeHermesEvent({ event: "tool.completed", data: { tool: "terminal", error: true } }))
    .toEqual({ type: "tool", phase: "completed", tool: "terminal", error: true });
  expect(normalizeHermesEvent({ event: "run.completed", data: { output: "Done." } })).toEqual({ type: "done", status: "completed", output: "Done." });
  expect(normalizeHermesEvent({ event: "run.failed", data: {} })).toEqual({ type: "done", status: "failed" });
  expect(normalizeHermesEvent({ event: "approval.request", data: { request_id: "req1", execution_generation: 3, prompt: "Run terminal?" } }))
    .toEqual({ type: "approval", requestId: "req1", executionGeneration: 3, prompt: "Run terminal?" });
});

it("drops unknown events", () => {
  expect(normalizeHermesEvent({ event: "heartbeat", data: {} })).toBeNull();
});

it("normalizes Hermes run JSON payloads without named SSE frames", () => {
  expect(normalizeHermesEvent({ event: "message", data: { event: "message.delta", delta: "Hello" } }))
    .toEqual({ type: "text", text: "Hello" });
  expect(normalizeHermesEvent({ event: "message", data: { event: "message.interim", text: "Working" } }))
    .toEqual({ type: "interim", text: "Working" });
  expect(normalizeHermesEvent({ event: "message", data: { event: "tool.started", tool: "search", preview: "query" } }))
    .toEqual({ type: "tool", phase: "started", tool: "search", preview: "query" });
  expect(normalizeHermesEvent({ event: "message", data: { event: "tool.completed", tool: "search" } }))
    .toEqual({ type: "tool", phase: "completed", tool: "search" });
  expect(normalizeHermesEvent({ event: "message", data: { event: "approval.request", request_id: "req1", execution_generation: 3, prompt: "Run?" } }))
    .toEqual({ type: "approval", requestId: "req1", executionGeneration: 3, prompt: "Run?" });
  expect(normalizeHermesEvent({ event: "message", data: { event: "approval.request", request_id: "req2", description: "Run command?", command: "ls" } }))
    .toEqual({ type: "approval", requestId: "req2", prompt: "Run command?\n\nls" });
  expect(normalizeHermesEvent({ event: "message", data: { event: "approval.request", prompt_id: "req3", execution_generation: 2, description: "Run command?", command: "ls" } }))
    .toEqual({ type: "approval", requestId: "req3", executionGeneration: 2, prompt: "Run command?\n\nls" });
  expect(normalizeHermesEvent({ event: "message", data: { event: "run.completed", output: "Final" } }))
    .toEqual({ type: "done", status: "completed", output: "Final" });
});
