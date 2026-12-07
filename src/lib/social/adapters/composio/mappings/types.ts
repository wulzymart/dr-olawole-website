import type { TargetKind } from "../../../types";
import type { PublishInput, PublishResult } from "../../types";

/** One Composio tool call inside a publish mapping. */
export interface PublishStep {
  tool: string;
  /** Builds the tool payload from the post and the outputs of earlier steps. */
  input: (post: PublishInput, prior: unknown[]) => Record<string, unknown>;
}

/** The tool calls and result shape for one platform/kind pair. */
export interface PublishMapping {
  /** Plans the steps for a post, so a mapping can expand to one step per media item. */
  steps: (post: PublishInput) => PublishStep[];
  result: (outputs: unknown[]) => PublishResult;
}

/** The mappings a single platform implements. */
export type PlatformMappings = Partial<Record<TargetKind, PublishMapping>>;

/** Reads the `id` a Composio tool returns, unwrapping up to three `data` levels. */
export function outputId(output: unknown): string {
  let value = output;
  for (let depth = 0; depth < 3; depth += 1) {
    if (!value || typeof value !== "object") break;
    const record = value as Record<string, unknown>;
    if (typeof record.id === "string" && record.id) return record.id;
    value = record.data;
  }
  throw new Error("Composio did not return an id for this step.");
}

/** The default result: the last step's output is the published post. */
export function resultFromLastOutput(outputs: unknown[]): PublishResult {
  return {
    providerPostId: outputId(outputs.at(-1)),
    publishedAt: new Date().toISOString(),
  };
}
