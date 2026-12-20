/** A Hermes stream event the chat UI can render. */
export type UiEvent =
  | { type: "text"; text: string }
  | { type: "interim"; text: string }
  | { type: "tool"; phase: "started" | "completed"; tool: string; preview?: string; error?: boolean }
  | { type: "approval"; requestId: string; executionGeneration?: number; prompt: string }
  | { type: "done"; status: "completed" | "failed" | "cancelled" | "interrupted"; output?: string }
  | { type: "error"; message: string };

type HermesEvent = { event: string; data: unknown };

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Maps a Hermes run event to a UI event, or null when the UI ignores it. */
export function normalizeHermesEvent(event: HermesEvent): UiEvent | null {
  const data = asRecord(event.data);
  const name = event.event === "message" ? asText(data.event) ?? event.event : event.event;

  switch (name) {
    case "message.delta":
    case "message.interim": {
      const text = (name === "message.delta" ? asText(data.delta) : undefined) ?? asText(event.data) ?? asText(data.text);
      if (text === undefined) return null;
      return name === "message.delta" ? { type: "text", text } : { type: "interim", text };
    }
    case "tool.started":
    case "tool.completed": {
      const preview = asText(data.preview);
      return {
        type: "tool",
        phase: name === "tool.started" ? "started" : "completed",
        tool: asText(data.tool) ?? "tool",
        ...(preview === undefined ? {} : { preview }),
        ...(data.error === true ? { error: true } : {}),
      };
    }
    case "approval.request": {
      const requestId = asText(data.request_id) ?? asText(data.prompt_id);
      const executionGeneration = data.execution_generation;
      if (!requestId || (executionGeneration !== undefined && (typeof executionGeneration !== "number" || !Number.isInteger(executionGeneration) || executionGeneration < 1))) return null;
      const prompt = asText(data.prompt) ?? [asText(data.description), asText(data.command)].filter(Boolean).join("\n\n");
      return { type: "approval", requestId, ...(typeof executionGeneration === "number" ? { executionGeneration } : {}), prompt };
    }
    case "run.completed":
    case "run.failed":
    case "run.cancelled":
    case "run.interrupted": {
      const status = name.slice("run.".length) as "completed" | "failed" | "cancelled" | "interrupted";
      const output = asText(data.output);
      return { type: "done", status, ...(output === undefined ? {} : { output }) };
    }
    default:
      return null;
  }
}
