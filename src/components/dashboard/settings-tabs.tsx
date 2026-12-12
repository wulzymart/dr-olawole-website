"use client";

import { useRouter } from "next/navigation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BookingRulesForm, GoogleCalendarCard, NotificationsForm, PaymentsForm, ProfileForm } from "./settings-forms";
import { AiSettingsForm } from "./ai-settings-form";
import type { SecretKey } from "@/lib/secrets-meta";
import type { PrivateSettings, SiteSettings } from "@/lib/types";
import type { AiSelection } from "@/lib/editorial/providers";

export function SettingsTabs(p: {
  initialTab: string;
  googleNotice?: { ok: boolean; msg: string };
  site: SiteSettings;
  priv: PrivateSettings;
  secrets: Record<SecretKey, { saved: boolean; hint: string | null }>;
  webhookBase: string;
  publishing: { keywordResearchConfigured: boolean; ai: { settings: AiSelection | null; configured: boolean } };
}) {
  const router = useRouter();
  const refresh = () => router.refresh();
  const tab = ["profile", "booking", "payments", "integrations", "publishing"].includes(p.initialTab) ? p.initialTab : "profile";
  return (
    <Tabs defaultValue={tab}>
      {p.googleNotice && (
        <p
          role="status"
          className={`mb-6 rounded-xl p-4 text-sm ${p.googleNotice.ok ? "bg-mint-100 text-pine-800" : "bg-amber-100 text-amber-900"}`}
        >
          {p.googleNotice.msg || (p.googleNotice.ok ? "Google Calendar connected." : "Google Calendar could not be connected.")}
        </p>
      )}
      <TabsList className="mb-8 flex-wrap">
        <TabsTrigger value="profile">Profile</TabsTrigger>
        <TabsTrigger value="booking">Booking rules</TabsTrigger>
        <TabsTrigger value="payments">Payments</TabsTrigger>
        <TabsTrigger value="integrations">Reminders and email</TabsTrigger>
        <TabsTrigger value="publishing">Publishing</TabsTrigger>
      </TabsList>
      <TabsContent value="profile"><ProfileForm site={p.site} /></TabsContent>
      <TabsContent value="booking"><BookingRulesForm priv={p.priv} /><GoogleCalendarCard /></TabsContent>
      <TabsContent value="payments"><PaymentsForm priv={p.priv} secrets={p.secrets} webhookBase={p.webhookBase} refresh={refresh} /></TabsContent>
      <TabsContent value="integrations"><NotificationsForm priv={p.priv} secrets={p.secrets} refresh={refresh} /></TabsContent>
      <TabsContent value="publishing" className="space-y-4">
        <section className="grid gap-2 rounded-2xl border bg-card p-5" aria-labelledby="keyword-settings-title">
          <h2 id="keyword-settings-title" className="font-semibold">Free keyword research</h2>
          <p className="text-sm text-muted-foreground">
            {p.publishing.keywordResearchConfigured ? "Sidecar configured in the server environment." : "Set KEYWORD_SIDECAR_URL (+ optional KEYWORD_SIDECAR_TOKEN) in the server environment."}
          </p>
        </section>
        <AiSettingsForm current={p.publishing.ai.settings} configured={p.publishing.ai.configured} secrets={p.secrets} refresh={refresh} />
      </TabsContent>
    </Tabs>
  );
}
