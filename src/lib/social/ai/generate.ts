import "server-only";
import { z } from "zod";
import { completeText, type Complete } from "@/lib/ai/complete";
import { aiOutputSchemas, parseAiJson, type AiAction, type AiOutput } from "./contracts";
import { promptFor } from "./prompts";

export { promptFor };

/**
 * Runs one AI action: a single completion attempt, then contract validation.
 * Provider failures surface as `AiCompletionError`; unreadable replies as `AiReplyError`.
 */
export async function generateSocialAi(
  action: AiAction,
  complete: Complete = completeText,
): Promise<AiOutput<AiAction["action"]>> {
  const reply = await complete(promptFor(action));
  // Indexing the schema map by the union action key loses the per-action correlation.
  const schema = aiOutputSchemas[action.action] as unknown as z.ZodType<AiOutput<AiAction["action"]>>;
  return parseAiJson(reply, schema);
}
