import { asc } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { socialScheduleSlots } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { secretStatus } from "@/lib/secrets";
import { accountStatusLabel, listAccounts, syncComposioAccounts } from "@/lib/social/accounts";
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

export default async function SocialAccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; tab?: string }>;
}) {
  await requireAdmin();
  const { connected, tab } = await searchParams;
  const secrets = await secretStatus();
  const composioKey = secrets.composio_api_key;

  let notice: AccountsNotice | null = null;
  const connectedPlatform = connected ? PLATFORMS.find((platform) => platform === connected) : undefined;
  if (connectedPlatform) {
    if (!composioKey.saved) {
      notice = { tone: "error", text: "Add your Composio API key before connecting an account." };
    } else {
      try {
        const imported = await syncComposioAccounts(connectedPlatform);
        notice = imported > 0
          ? { tone: "success", text: `${PLATFORM_LABELS[connectedPlatform]} is connected.` }
          : {
              tone: "error",
              text: `Composio has no active ${PLATFORM_LABELS[connectedPlatform]} connection yet. Finish the sign-in, then refresh this page.`,
            };
      } catch (error) {
        notice = { tone: "error", text: error instanceof Error ? error.message : "Could not confirm the connection with Composio." };
      }
    }
  }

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
