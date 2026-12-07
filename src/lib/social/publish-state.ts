import type { PostStatus, TargetStatus } from "./types";

export type PublishFailure = {
  status?: number;
  retryable?: boolean;
  message: string;
};

export type FailureKind = "auth" | "validation" | "rate_limit" | "network" | "server" | "unknown";

export type RetryDecision =
  | { action: "retry"; at: string }
  | { action: "fail"; accountExpired?: boolean };

/** Minutes to wait before attempt 1, 2, 3, 4 and 5. Five attempts is the cap. */
const BACKOFF_MINUTES = [1, 5, 30, 120, 360] as const;
const MAX_ATTEMPTS = 5;

function statusOf(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" && Number.isFinite(status) ? status : undefined;
}

export function classifyFailure(error: unknown): FailureKind {
  const status = statusOf(error);
  if (status !== undefined) {
    if (status === 401 || status === 403) return "auth";
    if (status === 429) return "rate_limit";
    if (status >= 500) return "server";
    if (status >= 400) return "validation";
  }
  if (error instanceof TypeError) return "network";
  return "unknown";
}

export function retryDecision(error: PublishFailure, attempts: number, now: Date): RetryDecision {
  const kind = classifyFailure(error);
  if (kind === "auth") return { action: "fail", accountExpired: true };
  if (kind === "validation") return { action: "fail" };
  if (kind === "unknown" && error.retryable !== true) return { action: "fail" };

  const attempt = Number.isFinite(attempts) ? Math.max(1, Math.floor(attempts)) : 1;
  if (attempt >= MAX_ATTEMPTS) return { action: "fail" };

  const minutes = BACKOFF_MINUTES[attempt - 1];
  return { action: "retry", at: new Date(now.getTime() + minutes * 60_000).toISOString() };
}

export function postStatus(targets: { status: TargetStatus }[]): PostStatus {
  const active = targets.filter((target) => target.status !== "cancelled" && target.status !== "skipped");
  if (active.length === 0) return "draft";
  if (active.some((target) => target.status === "publishing")) return "publishing";
  if (active.some((target) => target.status === "scheduled")) return "scheduled";

  const published = active.filter((target) => target.status === "published").length;
  const failed = active.filter((target) => target.status === "failed").length;
  if (published > 0 && failed > 0) return "partially_published";
  if (failed === active.length) return "failed";
  if (published === active.length) return "published";
  return "draft";
}
