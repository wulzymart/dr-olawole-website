"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ExternalLink, Inbox, Loader2, Mail, MailOpen, Reply, Send } from "lucide-react";
import { markInboxRead, replyToInboxItem } from "@/app/dashboard/social/actions";
import type { InboxKind } from "@/lib/social/adapters/types";
import { fmtDateTime } from "@/lib/format";
import { safeExternalHref } from "@/lib/social/links";
import { PLATFORM_LABELS } from "@/lib/social/platforms";
import type { Platform } from "@/lib/social/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";

export interface InboxItemSummary {
  id: string;
  platform: Platform;
  kind: InboxKind;
  authorName: string;
  body: string;
  permalink: string | null;
  receivedAt: string | null;
  read: boolean;
  repliedAt: string | null;
  replyBody: string | null;
  /** Whether this item's platform adapter can answer it from the studio. */
  replyable: boolean;
}

const KIND_LABELS: Record<InboxKind, string> = {
  comment: "Comment",
  dm: "DM",
  mention: "Mention",
  review: "Review",
};

const REPLY_MAX = 2000;

function InboxItem({ item, timezone }: { item: InboxItemSummary; timezone: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [replying, setReplying] = useState(false);
  const [draft, setDraft] = useState("");

  function toggleRead() {
    start(async () => {
      const result = await markInboxRead(item.id);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(result.message ?? "Updated");
      router.refresh();
    });
  }

  function sendReply() {
    start(async () => {
      const result = await replyToInboxItem({ id: item.id, body: draft });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setDraft("");
      setReplying(false);
      toast.success(result.message ?? "Reply sent");
      router.refresh();
    });
  }

  const permalink = safeExternalHref(item.permalink);

  return (
    <li className="grid gap-3 rounded-2xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{item.authorName || "Unknown author"}</span>
            <Badge variant="soft">{PLATFORM_LABELS[item.platform]}</Badge>
            <Badge variant="muted">{KIND_LABELS[item.kind]}</Badge>
            {!item.read && <Badge variant="coral">New</Badge>}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {item.receivedAt ? fmtDateTime(item.receivedAt, timezone) : "Time unknown"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {permalink ? (
            <Button asChild size="sm" variant="outline">
              <a href={permalink} target="_blank" rel="noreferrer">
                <ExternalLink /> Open
              </a>
            </Button>
          ) : item.permalink ? (
            <span className="text-xs text-muted-foreground">{item.permalink}</span>
          ) : null}
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={toggleRead}>
            {item.read ? <Mail /> : <MailOpen />} {item.read ? "Mark unread" : "Mark read"}
          </Button>
          {item.replyable && (
            <Button
              type="button"
              size="sm"
              variant={replying ? "ghost" : "default"}
              disabled={pending}
              onClick={() => setReplying((open) => !open)}
            >
              <Reply /> {replying ? "Cancel" : "Reply"}
            </Button>
          )}
        </div>
      </div>

      <p className="whitespace-pre-wrap text-sm">{item.body || "No text in this item."}</p>

      {item.repliedAt && (
        <div className="rounded-xl bg-muted/60 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Your reply · {fmtDateTime(item.repliedAt, timezone)}
          </p>
          {item.replyBody && <p className="mt-1 whitespace-pre-wrap text-sm">{item.replyBody}</p>}
        </div>
      )}

      {replying && item.replyable && (
        <div className="grid gap-2">
          <Field
            label="Your reply"
            htmlFor={`reply-${item.id}`}
            hint={`Sent through the connected account. ${REPLY_MAX} characters max.`}
          >
            <Textarea
              id={`reply-${item.id}`}
              rows={3}
              maxLength={REPLY_MAX}
              value={draft}
              placeholder="Write a reply…"
              onChange={(event) => setDraft(event.target.value)}
            />
          </Field>
          <div className="flex justify-end">
            <Button type="button" size="sm" disabled={pending || !draft.trim()} onClick={sendReply}>
              {pending ? <Loader2 className="animate-spin" /> : <Send />} Send reply
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

export function InboxManager({ items, timezone }: { items: InboxItemSummary[]; timezone: string }) {
  if (items.length === 0) {
    return (
      <Card>
        <CardContent className="py-16 text-center">
          <Inbox className="mx-auto size-8 text-muted-foreground" aria-hidden />
          <p className="mt-3 font-display text-xl font-semibold">Nothing in the inbox</p>
          <p className="mx-auto mt-1 max-w-prose text-muted-foreground">
            Comments, mentions and messages from your connected networks land here after the inbox sync runs.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <ul className="grid gap-3">
      {items.map((item) => (
        <InboxItem key={item.id} item={item} timezone={timezone} />
      ))}
    </ul>
  );
}
