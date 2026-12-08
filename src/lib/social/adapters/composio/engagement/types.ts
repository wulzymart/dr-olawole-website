import type { Platform } from "../../../types";
import type { MetricSnapshot, PublishResult } from "../../types";

/** The target kinds an analytics mapping can cover. */
export type InsightKind = "post" | "reel" | "story" | "video" | "short";

/** One supported metric of a {@link MetricSnapshot}. */
export type MetricKey = keyof MetricSnapshot;

/** The analytics read and normalization for one platform/kind pair. */
export interface InsightMapping {
  tool: string;
  /** Builds the tool payload from the published post. */
  input: (result: PublishResult) => Record<string, unknown>;
  /** Normalizes the tool output into the metrics the studio stores. */
  metrics: (value: unknown) => MetricSnapshot;
}

/** The analytics mappings a single platform implements. */
export type PlatformInsightMappings = Partial<Record<InsightKind, InsightMapping>>;

/** All analytics mappings, per platform. */
export type InsightMappings = Record<Platform, PlatformInsightMappings>;

/** Reads a number from a payload that may use numbers or numeric strings. */
export function numberFrom(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}
