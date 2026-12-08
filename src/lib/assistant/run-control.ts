/**
 * Tracks the run of one chat turn so a Stop pressed before the response headers
 * arrive still stops the Hermes run instead of only aborting the fetch.
 */
export class RunControl {
  private runId: string | null = null;
  private stopPending = false;

  /** Records the run id from the headers; returns it when a stop was pressed earlier. */
  attach(runId: string): string | null {
    this.runId = runId;
    if (!this.stopPending) return null;
    this.stopPending = false;
    return runId;
  }

  /** A stop press: the run id to stop now, or null when it is not known yet. */
  requestStop(): string | null {
    if (this.runId) return this.runId;
    this.stopPending = true;
    return null;
  }

  reset(): void {
    this.runId = null;
    this.stopPending = false;
  }
}

/** Posts a stop for a run; keepalive lets the request outlive the page. */
export function postStop(runId: string, keepalive = false): Promise<Response> {
  return fetch(`/api/assistant/runs/${encodeURIComponent(runId)}/stop`, {
    method: "POST",
    ...(keepalive ? { keepalive: true } : {}),
  });
}
