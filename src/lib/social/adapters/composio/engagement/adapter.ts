import "server-only";
import { PLATFORMS, type Platform, type TargetKind } from "../../../types";
import { getEngagementAdapter, registerEngagementAdapter } from "../../registry";
import type { EngagementAdapter, HistoryRecord, InboxRecord, MetricSnapshot, PublishResult } from "../../types";
import { composioRequest } from "../client";
import { recordProviderCall } from "../usage";
import { ACCOUNT_INSIGHT_MAPPINGS, HISTORY_MAPPINGS, INBOX_MAPPINGS, INSIGHT_MAPPINGS } from ".";
import type { InsightKind, InsightMapping } from "./types";

/** Composio wraps tool output in `data`; the mappings work on the payload itself. */
function unwrapData(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  return (value as Record<string, unknown>).data ?? value;
}

/**
 * Runs one Composio tool and meters it. The connected account id is only sent
 * when the caller has one; the mappings' arguments already carry the ids the
 * tools need.
 */
async function executeTool(
  tool: string,
  args: Record<string, unknown>,
  connectedAccountId?: string | null,
): Promise<unknown> {
  const body: Record<string, unknown> = { arguments: args };
  if (connectedAccountId) body.connected_account_id = connectedAccountId;
  const response = await composioRequest<unknown>(`/tools/execute/${tool}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  await recordProviderCall("composio");
  return unwrapData(response);
}

/** Keeps the first record for each platform-side id across the reads of one sync. */
function dedupe(records: InboxRecord[]): InboxRecord[] {
  const seen = new Set<string>();
  return records.filter((record) => {
    if (seen.has(record.externalId)) return false;
    seen.add(record.externalId);
    return true;
  });
}

/**
 * The Composio engagement adapter for one platform. A single wildcard instance
 * cannot know which platform it serves, so the sync registers one per platform.
 */
export function makeComposioEngagementAdapter(platform: Platform): EngagementAdapter {
  function insight(kind: TargetKind): InsightMapping | undefined {
    // The insight registry only maps the kinds a platform reports metrics for.
    return INSIGHT_MAPPINGS[platform][kind as InsightKind];
  }

  return {
    async analytics(result: PublishResult, kind: TargetKind): Promise<MetricSnapshot> {
      const mapping = insight(kind);
      if (!mapping) throw new Error(`No Composio engagement mapping for ${platform} ${kind}.`);
      return mapping.metrics(await executeTool(mapping.tool, mapping.input(result)));
    },

    async accountAnalytics(result: PublishResult): Promise<MetricSnapshot> {
      const mapping = ACCOUNT_INSIGHT_MAPPINGS[platform];
      if (!mapping) throw new Error(`No Composio account insight mapping for ${platform}.`);
      return mapping.metrics(await executeTool(mapping.tool, mapping.input(result)));
    },

    inboxKinds: () => INBOX_MAPPINGS[platform]?.kinds ?? [],

    async listInbox({ since, account, posts }): Promise<InboxRecord[]> {
      const mapping = INBOX_MAPPINGS[platform];
      if (!mapping) return [];

      const payloads: unknown[] = [];
      if (mapping.scope === "account") {
        // Account-scoped tools read the whole account, so one call covers every post.
        payloads.push(await executeTool(mapping.listTool, mapping.listInput(account, since)));
      } else {
        for (const post of posts) {
          payloads.push(await executeTool(mapping.listTool, mapping.listInput(account, post, since)));
        }
      }
      return dedupe(payloads.flatMap((payload) => mapping.items(payload, platform)));
    },

    async reply(item, body): Promise<void> {
      const mapping = INBOX_MAPPINGS[platform];
      if (!mapping?.replyTool) throw new Error(`No Composio reply tool for ${platform}.`);
      await executeTool(mapping.replyTool, mapping.replyInput(item, body));
    },

    async listHistory({ account }): Promise<HistoryRecord[]> {
      const mapping = HISTORY_MAPPINGS[platform];
      // No history tool, or no platform-side account to read it for.
      if (!mapping || !account.externalId) return [];
      return mapping.items(await executeTool(mapping.tool, mapping.input(account.externalId)));
    },
  };
}

/**
 * Installs one adapter per platform. An explicitly registered adapter (a
 * test fake, or a future override) wins over the built-in one.
 */
export function registerBuiltInEngagementAdapters(): void {
  for (const platform of PLATFORMS) {
    if (getEngagementAdapter("composio", platform)) continue;
    registerEngagementAdapter(`composio:${platform}`, makeComposioEngagementAdapter(platform));
  }
}
