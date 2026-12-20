"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Loader2, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  addRssFeed,
  connectAccount,
  deleteRssFeed,
  disconnectAccount,
  saveAccountExternalId,
  saveComposioKey,
  saveQueueSlots,
  startDirectConnect,
} from "@/app/dashboard/social/actions";
import { PLATFORM_LABELS } from "@/lib/social/platforms";
import { PLATFORMS, type AccountStatus, type Platform } from "@/lib/social/types";

export interface AccountSummary {
  id: string;
  platform: Platform;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
  /** Platform-side id (page, IG user, author URN) used by the publish mappings. */
  externalId: string | null;
  status: AccountStatus;
  statusLabel: string;
}

export interface QueueSlot {
  weekday: number;
  time: string;
  platform: Platform | null;
  capacity: number;
  active: boolean;
}

export interface FeedSummary {
  id: string;
  url: string;
  title: string;
  channels: Platform[];
  template: string;
  lastCheckedAt: string | null;
}

export interface ComposioKeyStatus {
  saved: boolean;
  hint: string | null;
}

export interface AccountsNotice {
  tone: "success" | "error";
  text: string;
}

const STATUS_VARIANT: Record<AccountStatus, "success" | "warning" | "danger" | "muted"> = {
  connected: "success",
  expired: "warning",
  error: "danger",
  disabled: "muted",
};

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const ANY_PLATFORM = "any";

function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || "?";
}

/* ------------------------------------------------------------------ */
/* Connections                                                         */
/* ------------------------------------------------------------------ */

/** The platform-side id a network needs to publish, editable by the owner. */
function ExternalIdForm({ account }: { account: AccountSummary }) {
  const router = useRouter();
  const [value, setValue] = useState(account.externalId ?? "");
  const [pending, start] = useTransition();
  const saved = account.externalId ?? "";

  function save() {
    start(async () => {
      const result = await saveAccountExternalId(account.id, value);
      if (result.ok) {
        toast.success(result.message ?? "Saved");
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  }

  return (
    <div className="mt-3 grid gap-1.5">
      <Label htmlFor={`external-id-${account.id}`} className="text-xs">Platform account id</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={`external-id-${account.id}`}
          className="h-9 max-w-64"
          value={value}
          maxLength={300}
          placeholder="Page, user or channel id"
          onChange={(event) => setValue(event.target.value)}
        />
        <Button type="button" size="sm" variant="outline" disabled={pending || value.trim() === saved} onClick={save}>
          {pending ? <Loader2 className="animate-spin" /> : null} Save
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Used by the network to publish. Leave it empty if the connection already provides it.
      </p>
    </div>
  );
}

export function ConnectionsManager({
  accounts,
  composioKey,
  directConfigured,
  notice,
}: {
  accounts: AccountSummary[];
  composioKey: ComposioKeyStatus;
  /** Platforms whose own OAuth app (client id and secret) is saved. */
  directConfigured: Record<Platform, boolean>;
  notice: AccountsNotice | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [keyValue, setKeyValue] = useState("");
  const [platform, setPlatform] = useState<Platform>("instagram");
  const [provider, setProvider] = useState<"composio" | "direct">("composio");

  const groups = PLATFORMS
    .map((p) => ({ platform: p, items: accounts.filter((account) => account.platform === p) }))
    .filter((group) => group.items.length > 0);

  const directReady = directConfigured[platform];
  const connectDisabled = pending || (provider === "direct" ? !directReady : !composioKey.saved);

  function saveKey() {
    start(async () => {
      const result = await saveComposioKey(keyValue);
      if (result.ok) {
        setKeyValue("");
        toast.success(result.message ?? "Saved");
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  }

  function connect() {
    start(async () => {
      if (provider === "direct") {
        const result = await startDirectConnect(platform);
        if (result.ok && result.url) window.location.assign(result.url);
        else if (!result.ok) toast.error(result.error);
        return;
      }
      const form = new FormData();
      form.set("platform", platform);
      const result = await connectAccount(form);
      if (result.ok && result.url) {
        window.location.assign(result.url);
      } else if (!result.ok) {
        toast.error(result.error);
      }
    });
  }

  function disconnect(account: AccountSummary) {
    const label = account.displayName || PLATFORM_LABELS[account.platform];
    if (!window.confirm(`Disconnect ${label}? Published history is kept.`)) return;
    start(async () => {
      const result = await disconnectAccount(account.id);
      if (result.ok) {
        toast.success(result.message ?? "Disconnected");
        // Drop any display-only OAuth notice and re-render from a clean URL.
        router.replace("/dashboard/social/accounts");
      } else {
        toast.error(result.error);
      }
    });
  }

  return (
    <div className="grid gap-6">
      {notice && (
        <p
          role="status"
          className={`rounded-xl px-4 py-3 text-sm font-medium ${
            notice.tone === "success" ? "bg-mint-100 text-pine-900" : "bg-red-100 text-red-900"
          }`}
        >
          {notice.text}
        </p>
      )}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Composio API key</CardTitle>
            {composioKey.saved && (
              <Badge variant="success"><Check className="size-3" /> Key saved{composioKey.hint ? ` ${composioKey.hint}` : ""}</Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            Copy a project API key from Composio Project Settings → API Keys. Direct connections use each network&apos;s own OAuth app.
          </p>
        </CardHeader>
        <CardContent className="grid gap-3">
          <Label htmlFor="composio-key">{composioKey.saved ? "New Composio API key" : "Composio API key"}</Label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="composio-key"
              type="password"
              autoComplete="off"
              className="max-w-md"
              value={keyValue}
              disabled={pending}
              onChange={(e) => setKeyValue(e.target.value)}
              placeholder={composioKey.saved ? "Enter a replacement key" : "Your Composio API key"}
            />
            <Button type="button" disabled={pending || !keyValue.trim()} onClick={saveKey}>
              {pending ? <Loader2 className="animate-spin" /> : null} {composioKey.saved ? "Update key" : "Save key"}
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">The key is verified with Composio and encrypted before saving. A verified new key replaces the existing one.</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Add an account</CardTitle>
          <p className="text-sm text-muted-foreground">
            Pick a network and how to connect it, then finish its sign-in page. You come back here when it is done.
          </p>
        </CardHeader>
        <CardContent className="grid gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid gap-2">
              <Label htmlFor="connect-platform">Network</Label>
              <Select value={platform} onValueChange={(value) => setPlatform(value as Platform)}>
                <SelectTrigger id="connect-platform" className="w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PLATFORMS.map((p) => (
                    <SelectItem key={p} value={p}>{PLATFORM_LABELS[p]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="connect-provider">Connection</Label>
              <Select value={provider} onValueChange={(value) => setProvider(value as "composio" | "direct")}>
                <SelectTrigger id="connect-provider" className="w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="composio">Composio</SelectItem>
                  <SelectItem value="direct">Direct OAuth app</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button type="button" disabled={connectDisabled} onClick={connect}>
              {pending ? <Loader2 className="animate-spin" /> : <Plus />}
              {provider === "direct" ? "Connect directly" : "Connect with Composio"}
            </Button>
          </div>
          {provider === "direct" && !directReady && (
            <p className="text-sm text-muted-foreground">
              No {PLATFORM_LABELS[platform]} OAuth app is configured yet. Save its client ID and secret under Settings,
              or connect with Composio.
            </p>
          )}
          {provider === "composio" && !composioKey.saved && (
            <p className="text-sm text-muted-foreground">Save your Composio key above to connect through Composio.</p>
          )}
        </CardContent>
      </Card>

      {groups.length === 0 ? (
        <Card>
          <CardContent className="py-14 text-center">
            <p className="font-display text-xl font-semibold">No accounts connected yet</p>
            <p className="mt-1 text-muted-foreground">
              {composioKey.saved || Object.values(directConfigured).some(Boolean)
                ? "Connect your first network above."
                : "Save your Composio key above to connect a network."}
            </p>
          </CardContent>
        </Card>
      ) : (
        groups.map((group) => (
          <section key={group.platform} aria-labelledby={`platform-${group.platform}`} className="grid gap-3">
            <h2 id={`platform-${group.platform}`} className="font-display text-xl font-semibold">
              {PLATFORM_LABELS[group.platform]}
            </h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {group.items.map((account) => (
                <Card key={account.id}>
                  <CardContent className="flex items-start gap-4 p-5">
                    {account.avatarUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={account.avatarUrl} alt="" className="size-11 rounded-full object-cover" />
                    ) : (
                      <span className="grid size-11 shrink-0 place-items-center rounded-full bg-mint-100 font-display text-lg font-semibold text-pine-900">
                        {initial(account.displayName || PLATFORM_LABELS[account.platform])}
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{account.displayName || PLATFORM_LABELS[account.platform]}</p>
                      {account.username && <p className="truncate text-sm text-muted-foreground">@{account.username}</p>}
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <Badge variant={STATUS_VARIANT[account.status]}>{account.statusLabel}</Badge>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="text-destructive"
                          disabled={pending}
                          onClick={() => disconnect(account)}
                        >
                          <Trash2 /> Disconnect
                        </Button>
                      </div>
                      <ExternalIdForm account={account} />
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Queue                                                               */
/* ------------------------------------------------------------------ */

const blankSlot = (): QueueSlot => ({ weekday: 1, time: "09:00", platform: null, capacity: 1, active: true });

export function QueueEditor({ slots, timezone }: { slots: QueueSlot[]; timezone: string }) {
  const router = useRouter();
  const [rows, setRows] = useState<QueueSlot[]>(slots);
  const [pending, start] = useTransition();

  const setRow = (index: number, patch: Partial<QueueSlot>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  function save() {
    start(async () => {
      const result = await saveQueueSlots(rows.map((row) => ({ ...row, accountId: null })));
      if (result.ok) {
        toast.success(result.message ?? "Queue saved");
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  }

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Weekly queue</CardTitle>
          <p className="text-sm text-muted-foreground">
            Posts that use the queue land in these slots. Times are in {timezone.replace("_", " ")}. Saving replaces the whole queue.
          </p>
        </CardHeader>
        <CardContent className="grid gap-4">
          {rows.length === 0 ? (
            <p className="py-8 text-center text-muted-foreground">No slots yet. Add one below.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Day</TableHead>
                  <TableHead>Time</TableHead>
                  <TableHead>Platform</TableHead>
                  <TableHead>Capacity</TableHead>
                  <TableHead>Active</TableHead>
                  <TableHead><span className="sr-only">Remove</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row, index) => (
                  <TableRow key={index}>
                    <TableCell>
                      <Select value={String(row.weekday)} onValueChange={(value) => setRow(index, { weekday: Number(value) })}>
                        <SelectTrigger aria-label={`Day for slot ${index + 1}`} className="h-10 min-w-32">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {WEEKDAYS.map((label, i) => (
                            <SelectItem key={label} value={String(i + 1)}>{label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell>
                      <Input
                        type="time"
                        aria-label={`Time for slot ${index + 1}`}
                        className="h-10 w-32"
                        value={row.time}
                        onChange={(e) => setRow(index, { time: e.target.value })}
                      />
                    </TableCell>
                    <TableCell>
                      <Select
                        value={row.platform ?? ANY_PLATFORM}
                        onValueChange={(value) => setRow(index, { platform: value === ANY_PLATFORM ? null : (value as Platform) })}
                      >
                        <SelectTrigger aria-label={`Platform for slot ${index + 1}`} className="h-10 min-w-36">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={ANY_PLATFORM}>Any platform</SelectItem>
                          {PLATFORMS.map((p) => (
                            <SelectItem key={p} value={p}>{PLATFORM_LABELS[p]}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell>
                      <Input
                        type="number"
                        min={1}
                        max={10}
                        aria-label={`Capacity for slot ${index + 1}`}
                        className="h-10 w-20"
                        value={row.capacity}
                        onChange={(e) => setRow(index, { capacity: Number(e.target.value) })}
                      />
                    </TableCell>
                    <TableCell>
                      <Switch
                        aria-label={`Active for slot ${index + 1}`}
                        checked={row.active}
                        onCheckedChange={(checked) => setRow(index, { active: checked })}
                      />
                    </TableCell>
                    <TableCell>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove slot ${index + 1}`}
                        onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
                      >
                        <Trash2 />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={rows.length >= 50}
              onClick={() => setRows((current) => [...current, blankSlot()])}
            >
              <Plus /> Add slot
            </Button>
            <Button type="button" disabled={pending} onClick={save}>
              {pending ? <Loader2 className="animate-spin" /> : null} Save queue
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* RSS feeds                                                           */
/* ------------------------------------------------------------------ */

const DEFAULT_FEED_TEMPLATE = "{{title}}\n\n{{content}}\n\n{{link}}";

/** A stable UTC label: the server and the browser must render the same string. */
function checkedLabel(value: string | null): string {
  if (!value) return "Not checked yet";
  return `Checked ${value.slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * Adds and removes the feeds whose new items become drafts. The cron poll does
 * the importing; this panel only manages the settings.
 */
export function RssFeeds({ feeds }: { feeds: FeedSummary[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [url, setUrl] = useState("");
  const [channels, setChannels] = useState<Platform[]>([]);
  const [template, setTemplate] = useState(DEFAULT_FEED_TEMPLATE);

  function toggleChannel(platform: Platform, checked: boolean) {
    setChannels((current) =>
      checked ? [...current, platform] : current.filter((item) => item !== platform));
  }

  function add() {
    start(async () => {
      const result = await addRssFeed({ url, platforms: channels, template });
      if (result.ok) {
        setUrl("");
        setChannels([]);
        setTemplate(DEFAULT_FEED_TEMPLATE);
        toast.success(result.message ?? "Feed added");
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  }

  function remove(feed: FeedSummary) {
    if (!window.confirm(`Remove ${feed.title || feed.url}? The drafts it already created are kept.`)) return;
    start(async () => {
      const result = await deleteRssFeed(feed.id);
      if (result.ok) {
        toast.success(result.message ?? "Feed removed");
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  }

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Add a feed</CardTitle>
          <p className="text-sm text-muted-foreground">
            New items become drafts for the channels you pick. Nothing is published automatically.
          </p>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="feed-url">Feed URL</Label>
            <Input
              id="feed-url"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://example.com/feed.xml"
            />
          </div>
          <div className="grid gap-2">
            <Label>Channels</Label>
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              {PLATFORMS.map((platform) => (
                <div key={platform} className="flex items-center gap-2 text-sm">
                  <Switch
                    id={`feed-channel-${platform}`}
                    checked={channels.includes(platform)}
                    onCheckedChange={(checked) => toggleChannel(platform, checked)}
                  />
                  <Label htmlFor={`feed-channel-${platform}`} className="font-normal">
                    {PLATFORM_LABELS[platform]}
                  </Label>
                </div>
              ))}
            </div>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="feed-template">Template</Label>
            <Textarea
              id="feed-template"
              rows={4}
              value={template}
              onChange={(event) => setTemplate(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Use {"{{title}}"}, {"{{link}}"} and {"{{content}}"}. Leave it empty for a title, summary and link.
            </p>
          </div>
          <Button type="button" disabled={pending || !url.trim() || channels.length === 0} onClick={add}>
            {pending ? <Loader2 className="animate-spin" /> : <Plus />} Add feed
          </Button>
        </CardContent>
      </Card>

      {feeds.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-muted-foreground">No feeds yet.</CardContent>
        </Card>
      ) : (
        <div className="grid gap-3">
          {feeds.map((feed) => (
            <Card key={feed.id}>
              <CardContent className="flex flex-wrap items-start justify-between gap-3 p-5">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{feed.title || feed.url}</p>
                  <p className="truncate text-sm text-muted-foreground">{feed.url}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {feed.channels.map((platform) => (
                      <Badge key={platform} variant="muted">{PLATFORM_LABELS[platform]}</Badge>
                    ))}
                    <span className="text-xs text-muted-foreground">{checkedLabel(feed.lastCheckedAt)}</span>
                  </div>
                  {feed.template && (
                    <p className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground">{feed.template}</p>
                  )}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                  disabled={pending}
                  onClick={() => remove(feed)}
                >
                  <Trash2 /> Remove
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
