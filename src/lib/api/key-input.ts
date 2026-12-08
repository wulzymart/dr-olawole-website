import { z } from "zod";
import { SCOPES } from "./scopes";

/** What the dashboard form and the CLI both accept before a key is created. */
export const apiKeyInput = z.object({
  name: z.string().trim().min(1, "Give the key a name.").max(80, "Keep the name under 80 characters."),
  scopes: z.array(z.enum(SCOPES)).min(1, "Choose at least one scope."),
});

export type ApiKeyInput = z.infer<typeof apiKeyInput>;
