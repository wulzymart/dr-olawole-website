import Link from "next/link";
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { getDb } from "@/lib/db";
import { socialAccounts, socialInboxItems } from "@/lib/db/schema";
import { registerBuiltInEngagementAdapters } from "@/lib/social/adapters/composio/engagement/adapter";
import { getEngagementAdapter } from "@/lib/social/adapters/registry";
import type { InboxKind } from "@/lib/social/adapters/types";
import {
  canReply,
  decodeInboxCursor,
  encodeInboxCursor,
  INBOX_KINDS,
  INBOX_PAGE_SIZE,
  inboxFilter,
  providerOf,
  type InboxCursor,
} from "@/lib/social/inbox";
import { PLATFORM_LABELS } from "@/lib/social/platforms";
import { PLATFORMS, type Platform } from "@/lib/social/types";
import { PageHeader } from "@/components/dashboard/page-header";
import { InboxManager, type InboxItemSummary } from "@/components/dashboard/social/inbox-manager";
import { cn } from "@/lib/utils";

const INBOX_PATH = "/dashboard/social/inbox";

const KIND_LABELS: Record<InboxKind, string> = {
  comment: "Comments",
  dm: "DMs",
  mention: "Mentions",
  review: "Reviews",
};

interface InboxSelection {
  kind?: InboxKind;
  unread?: boolean;
  platform?: Platform;
  cursor?: string;
}

/** The inbox URL for one filter selection; the cursor only survives its own filters. */
function inboxHref(selection: InboxSelection): string {
  const params = new URLSearchParams();
  if (selection.kind) params.set("kind", selection.kind);
  if (selection.unread) params.set("unread", "1");
  if (selection.platform) params.set("platform", selection.platform);
  if (selection.cursor) params.set("cursor", selection.cursor);
  const query = params.toString();
  return query ? `${INBOX_PATH}?${query}` : INBOX_PATH;
}

/** The rows after a cursor in `received_at desc, id desc` order, with null times last. */
function cursorAfter(cursor: InboxCursor) {
  if (cursor.receivedAt === null) {
    return and(isNull(socialInboxItems.received_at), lt(socialInboxItems.id, cursor.id));
  }
  return or(
    lt(socialInboxItems.received_at, cursor.receivedAt),
    and(eq(socialInboxItems.received_at, cursor.receivedAt), lt(socialInboxItems.id, cursor.id)),
    isNull(socialInboxItems.received_at),
  );
}

function FilterPill({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "rounded-full px-4 py-2 text-sm font-semibold transition-colors",
        active ? "bg-pine-950 text-white" : "text-pine-900 hover:bg-white",
      )}
    >
      {children}
    </Link>
  );
}

export default async function SocialInboxPage({
  searchParams,
}: {
  searchParams: Promise<{
    kind?: string | string[];
    unread?: string | string[];
    platform?: string | string[];
    cursor?: string | string[];
  }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const single = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
  const parsed = inboxFilter.safeParse({
    kind: single(params.kind),
    unread: single(params.unread),
    platform: single(params.platform),
    cursor: single(params.cursor),
  });
  const filter = parsed.success ? parsed.data : {};
  const selection: InboxSelection = {
    kind: filter.kind,
    unread: filter.unread,
    platform: filter.platform,
  };
  const cursor = decodeInboxCursor(filter.cursor);
  const { site } = await loadSettings();
  const timezone = site.timezone;

  const conditions = [];
  if (filter.kind) conditions.push(eq(socialInboxItems.kind, filter.kind));
  if (filter.platform) conditions.push(eq(socialInboxItems.platform, filter.platform));
  if (filter.unread) conditions.push(eq(socialInboxItems.read, false));
  if (cursor) conditions.push(cursorAfter(cursor));

  // One extra row tells whether an older page exists without counting.
  const rows = await getDb().select({
    id: socialInboxItems.id,
    platform: socialInboxItems.platform,
    kind: socialInboxItems.kind,
    author_name: socialInboxItems.author_name,
    body: socialInboxItems.body,
    permalink: socialInboxItems.permalink,
    received_at: socialInboxItems.received_at,
    read: socialInboxItems.read,
    replied_at: socialInboxItems.replied_at,
    reply_body: socialInboxItems.reply_body,
    provider: socialAccounts.provider,
  })
    .from(socialInboxItems)
    .innerJoin(socialAccounts, eq(socialInboxItems.account_id, socialAccounts.id))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(sql`${socialInboxItems.received_at} desc nulls last`, desc(socialInboxItems.id))
    .limit(INBOX_PAGE_SIZE + 1);

  const page = rows.slice(0, INBOX_PAGE_SIZE);
  const nextCursor = rows.length > INBOX_PAGE_SIZE ? encodeInboxCursor(page[page.length - 1]) : null;

  registerBuiltInEngagementAdapters();
  const items: InboxItemSummary[] = page.map((row) => {
    const adapter = getEngagementAdapter(providerOf(row.provider), row.platform);
    return {
      id: row.id,
      platform: row.platform,
      kind: row.kind,
      authorName: row.author_name,
      body: row.body,
      permalink: row.permalink,
      receivedAt: row.received_at,
      read: row.read,
      repliedAt: row.replied_at,
      replyBody: row.reply_body,
      replyable: canReply(adapter, { kind: row.kind, platform: row.platform }),
    };
  });

  return (
    <>
      <PageHeader
        title="Inbox"
        description="Comments, mentions and messages from every connected network, answered in one place."
      />

      <div className="mb-5 grid gap-2">
        <nav aria-label="Filter by kind" className="flex flex-wrap gap-1 rounded-full bg-mint-100 p-1">
          <FilterPill href={inboxHref({ ...selection, kind: undefined })} active={!selection.kind}>
            All kinds
          </FilterPill>
          {INBOX_KINDS.map((kind) => (
            <FilterPill key={kind} href={inboxHref({ ...selection, kind })} active={selection.kind === kind}>
              {KIND_LABELS[kind]}
            </FilterPill>
          ))}
          <FilterPill href={inboxHref({ ...selection, unread: !selection.unread })} active={Boolean(selection.unread)}>
            Unread only
          </FilterPill>
        </nav>
        <nav aria-label="Filter by network" className="flex flex-wrap gap-1 rounded-full bg-mint-100 p-1">
          <FilterPill href={inboxHref({ ...selection, platform: undefined })} active={!selection.platform}>
            All networks
          </FilterPill>
          {PLATFORMS.map((platform) => (
            <FilterPill
              key={platform}
              href={inboxHref({ ...selection, platform })}
              active={selection.platform === platform}
            >
              {PLATFORM_LABELS[platform]}
            </FilterPill>
          ))}
        </nav>
      </div>

      <InboxManager items={items} timezone={timezone} />

      {nextCursor && (
        <div className="mt-5 flex justify-center">
          <Link
            href={inboxHref({ ...selection, cursor: nextCursor })}
            className="rounded-full border border-pine-900/25 px-5 py-2 text-sm font-semibold hover:bg-pine-900 hover:text-cream"
          >
            Older items
          </Link>
        </div>
      )}
    </>
  );
}
