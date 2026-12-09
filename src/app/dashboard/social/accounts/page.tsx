import { asc, desc } from "drizzle-orm";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { socialFeeds, socialScheduleSlots } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { secretStatus } from "@/lib/secrets";
import { accountStatusLabel, listAccounts, shouldSyncAccounts, syncComposioAccounts } from "@/lib/social/accounts";
import { DIRECT_PROVIDERS } from "@/lib/social/oauth/config";
import { PLATFORM_LABELS } from "@/lib/social/platforms";
import { feedTargetList } from "@/lib/social/rss/sync";
import { PLATFORMS, type Platform } from "@/lib/social/types";
import { PageHeader } from "@/components/dashboard/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ConnectionsManager,
  QueueEditor,
  RssFeeds,
  type AccountSummary,
  type AccountsNotice,
  type FeedSummary,
  type QueueSlot,
} from "@/components/dashboard/social/accounts-manager";

const ACCOUNTS_PATH = "/dashboard/social/accounts";

export default async function SocialAccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; connectedAccount?: string; connectError?: string; via?: string; tab?: string }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const { tab } = params;
  const direct = params.via === "direct";
  const secrets = await secretStatus();
  const composioKey = secrets.composio_api_key;

  // Consume the OAuth callback exactly once, then move to a clean URL whose
  // parameters only display a notice. A refresh after Disconnect can never
  // re-import the account because nothing on the clean URL triggers a sync.
  if (shouldSyncAccounts(params)) {
    let imported = 0;
    if (composioKey.saved) {
      try {
        imported = await syncComposioAccounts(params.connected);
      } catch {
        imported = -1;
      }
    }
    redirect(`${ACCOUNTS_PATH}?${imported > 0 ? "connectedAccount" : "connectError"}=${params.connected}`);
  }

  // A direct callback keeps `connected` for its success notice because the
  // route already stored the account; only a Composio callback runs a sync.
  const connectedParam = params.connectedAccount ?? (direct ? params.connected : undefined);
  const connectedPlatform = connectedParam
    ? PLATFORMS.find((platform) => platform === connectedParam)
    : undefined;
  const failedPlatform = params.connectError
    ? PLATFORMS.find((platform) => platform === params.connectError)
    : undefined;
  const notice: AccountsNotice | null = connectedPlatform
    ? { tone: "success", text: `${PLATFORM_LABELS[connectedPlatform]} is connected.` }
    : failedPlatform
      ? {
          tone: "error",
          text: direct
            ? `Could not connect ${PLATFORM_LABELS[failedPlatform]} directly. Check its OAuth app credentials under Settings, then try again.`
            : `Could not confirm the ${PLATFORM_LABELS[failedPlatform]} connection. Check your Composio key, finish the sign-in, then connect again.`,
        }
      : null;

  const directConfigured = Object.fromEntries(
    PLATFORMS.map((platform) => {
      const config = DIRECT_PROVIDERS[platform];
      return [platform, secrets[config.clientIdKey].saved && secrets[config.clientSecretKey].saved];
    }),
  ) as Record<Platform, boolean>;

  const [accounts, slotRows, feedRows, { site }] = await Promise.all([
    listAccounts(),
    getDb().select().from(socialScheduleSlots)
      .orderBy(asc(socialScheduleSlots.weekday), asc(socialScheduleSlots.time)),
    getDb().select().from(socialFeeds).orderBy(desc(socialFeeds.created_at)),
    loadSettings(),
  ]);

  const summaries: AccountSummary[] = accounts.map((account) => ({
    id: account.id,
    platform: account.platform,
    displayName: account.display_name,
    username: account.username,
    avatarUrl: account.avatar_url,
    externalId: account.external_id,
    status: account.status,
    statusLabel: accountStatusLabel(account.status),
  }));

  const slots: QueueSlot[] = slotRows.map((slot) => ({
    weekday: slot.weekday,
    time: slot.time.slice(0, 5),
    platform: slot.platform,
    capacity: slot.capacity,
    active: slot.active,
  }));

  const feeds: FeedSummary[] = feedRows.map((feed) => ({
    id: feed.id,
    url: feed.url,
    title: feed.title,
    channels: feedTargetList(feed.targets).map((target) => target.platform),
    template: feed.template,
    lastCheckedAt: feed.last_checked_at,
  }));

  return (
    <>
      <PageHeader title="Social accounts" description="Connect your networks, set the weekly queue and import feeds." />
      <Tabs defaultValue={tab === "queue" ? "queue" : tab === "rss" ? "rss" : "connections"}>
        <TabsList>
          <TabsTrigger value="connections">Connections</TabsTrigger>
          <TabsTrigger value="queue">Queue</TabsTrigger>
          <TabsTrigger value="rss">RSS</TabsTrigger>
        </TabsList>
        <TabsContent value="connections">
          <ConnectionsManager
            accounts={summaries}
            composioKey={composioKey}
            directConfigured={directConfigured}
            notice={notice}
          />
        </TabsContent>
        <TabsContent value="queue">
          <QueueEditor slots={slots} timezone={site.timezone} />
        </TabsContent>
        <TabsContent value="rss">
          <RssFeeds feeds={feeds} />
        </TabsContent>
      </Tabs>
    </>
  );
}
