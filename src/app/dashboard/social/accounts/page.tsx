import { asc } from "drizzle-orm";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { socialScheduleSlots } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { secretStatus } from "@/lib/secrets";
import { accountStatusLabel, listAccounts, shouldSyncAccounts, syncComposioAccounts } from "@/lib/social/accounts";
import { PLATFORM_LABELS } from "@/lib/social/platforms";
import { PLATFORMS } from "@/lib/social/types";
import { PageHeader } from "@/components/dashboard/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ConnectionsManager,
  QueueEditor,
  type AccountSummary,
  type AccountsNotice,
  type QueueSlot,
} from "@/components/dashboard/social/accounts-manager";

const ACCOUNTS_PATH = "/dashboard/social/accounts";

export default async function SocialAccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; connectedAccount?: string; connectError?: string; tab?: string }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const { tab } = params;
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

  const connectedPlatform = params.connectedAccount
    ? PLATFORMS.find((platform) => platform === params.connectedAccount)
    : undefined;
  const failedPlatform = params.connectError
    ? PLATFORMS.find((platform) => platform === params.connectError)
    : undefined;
  const notice: AccountsNotice | null = connectedPlatform
    ? { tone: "success", text: `${PLATFORM_LABELS[connectedPlatform]} is connected.` }
    : failedPlatform
      ? {
          tone: "error",
          text: `Could not confirm the ${PLATFORM_LABELS[failedPlatform]} connection. Check your Composio key, finish the sign-in, then connect again.`,
        }
      : null;

  const [accounts, slotRows, { site }] = await Promise.all([
    listAccounts(),
    getDb().select().from(socialScheduleSlots)
      .orderBy(asc(socialScheduleSlots.weekday), asc(socialScheduleSlots.time)),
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

  return (
    <>
      <PageHeader title="Social accounts" description="Connect your networks and set the weekly queue." />
      <Tabs defaultValue={tab === "queue" ? "queue" : "connections"}>
        <TabsList>
          <TabsTrigger value="connections">Connections</TabsTrigger>
          <TabsTrigger value="queue">Queue</TabsTrigger>
        </TabsList>
        <TabsContent value="connections">
          <ConnectionsManager accounts={summaries} composioKey={composioKey} notice={notice} />
        </TabsContent>
        <TabsContent value="queue">
          <QueueEditor slots={slots} timezone={site.timezone} />
        </TabsContent>
      </Tabs>
    </>
  );
}
