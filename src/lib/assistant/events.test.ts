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
