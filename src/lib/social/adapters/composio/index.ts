import type { Platform, TargetKind } from "../../types";
import type { PublishAdapter, PublishInput, PublishResult } from "../types";
import { composioRequest } from "./client";
import { MAPPINGS } from "./mappings";
import { recordProviderCall } from "./usage";

/** Composio wraps tool output in `data`; the mapping contract works on the payload itself. */
function unwrapData(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  return (value as Record<string, unknown>).data ?? value;
}

/** Executes the Composio mapping for a platform and kind, metering every step. */
export class ComposioAdapter implements PublishAdapter {
  readonly provider = "composio" as const;

  supports(platform: Platform, kind: TargetKind): boolean {
    return MAPPINGS[platform]?.[kind] !== undefined;
  }

  async publish(input: PublishInput): Promise<PublishResult> {
    const mapping = MAPPINGS[input.platform]?.[input.kind];
    if (!mapping) {
      throw new Error(`No Composio mapping for ${input.platform} ${input.kind}.`);
    }

    const outputs: unknown[] = [];
    for (const step of mapping.steps(input)) {
      const response = await composioRequest<unknown>(step.tool, {
        method: "POST",
        body: JSON.stringify(step.input(input, outputs)),
      });
      outputs.push(unwrapData(response));
      await recordProviderCall("composio");
    }
    return mapping.result(outputs);
  }
}
