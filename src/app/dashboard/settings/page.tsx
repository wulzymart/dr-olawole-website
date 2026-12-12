import { headers } from "next/headers";
import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { editorialAiStatus, getAiSettings } from "@/lib/editorial/config";
import { isKeywordResearchConfigured } from "@/lib/seo/free-provider";
import { secretStatus } from "@/lib/secrets";
import { PageHeader } from "@/components/dashboard/page-header";
import { SettingsTabs } from "@/components/dashboard/settings-tabs";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string; google?: string; msg?: string }> }) {
  const { tab, google, msg } = await searchParams;
  await requireAdmin();
  const { site, priv } = await loadSettings();
  const secrets = await secretStatus();
  const ai = { settings: await getAiSettings(), configured: (await editorialAiStatus()).configured };
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  const webhookBase = `${h.get("x-forwarded-proto") ?? "https"}://${host}`;
  return (
    <>
      <PageHeader title="Settings" description="Your profile, booking rules, payments, reminders and publishing." />
      <SettingsTabs initialTab={tab ?? "profile"} googleNotice={google ? { ok: google === "connected", msg: msg ?? "" } : undefined} site={site} priv={priv} secrets={secrets} webhookBase={webhookBase} publishing={{ keywordResearchConfigured: isKeywordResearchConfigured(), ai }} />
    </>
  );
}
