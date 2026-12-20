/** The three states the Hermes gateway health probe can report. */
export type HermesHealth = "ok" | "unreachable" | "unauthorized";

/**
 * Client-safe copy for each gateway state: a short label for a badge and an
 * actionable hint telling the owner what to do next.
 */
export function hermesStatusCopy(status: HermesHealth): { label: string; hint: string } {
  switch (status) {
    case "ok":
      return { label: "Gateway connected", hint: "The Hermes gateway accepted the assistant's API key." };
    case "unauthorized":
      return {
        label: "API key missing or rejected",
        hint: "Check the configured HERMES_API_KEY or save the gateway API key below, then reload.",
      };
    case "unreachable":
      return {
        label: "Gateway unreachable",
        hint: "Start the hermes gateway at the URL below, then reload to check it again.",
      };
  }
}
