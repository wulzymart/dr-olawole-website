"use client";

import Link from "next/link";
import {
  AtSign,
  Briefcase,
  Camera,
  MessageCircle,
  Music,
  Play,
  TriangleAlert,
  Users,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { fmtTime } from "@/lib/format";
import { PLATFORM_LABELS } from "@/lib/social/platforms";
import type { CalendarPost } from "@/lib/social/calendar";
import type { Platform, PostStatus } from "@/lib/social/types";
import { cn } from "@/lib/utils";

/** The dataTransfer type that carries a post id between calendar cells. */
export const DRAG_TYPE = "application/x-social-post";

export const POST_STATUS_LABELS: Record<PostStatus, string> = {
  idea: "Idea",
  draft: "Draft",
  ready: "Ready",
  scheduled: "Scheduled",
  publishing: "Publishing",
  published: "Published",
  partially_published: "Partly published",
  failed: "Failed",
  cancelled: "Cancelled",
};

const STATUS_VARIANT: Record<PostStatus, "success" | "warning" | "danger" | "muted" | "soft"> = {
  idea: "muted",
  draft: "muted",
  ready: "soft",
  scheduled: "soft",
  publishing: "warning",
  published: "success",
  partially_published: "warning",
  failed: "danger",
  cancelled: "muted",
};

/** Generic icons stand in for the network logos the icon set no longer ships. */
const PLATFORM_ICONS: Record<Platform, LucideIcon> = {
  youtube: Play,
  facebook: Users,
  instagram: Camera,
  linkedin: Briefcase,
  tiktok: Music,
  x: AtSign,
  threads: MessageCircle,
};

function postPlatforms(post: CalendarPost): Platform[] {
  return [...new Set(post.targets.map((target) => target.platform))];
}

/**
 * One post on the calendar: its networks, local time, status and a failure
 * marker. Draggable when the surrounding day grid can accept a drop.
 */
export function PostCard({
  post,
  timezone,
  draggable = false,
}: {
  post: CalendarPost;
  timezone: string;
  draggable?: boolean;
}) {
  const failures = post.targets.filter((target) => target.status === "failed");
  const failed = failures.length > 0 || post.status === "failed" || post.status === "partially_published";
  const title = post.title.trim() || post.body.trim() || "Untitled post";
  const failureText = failures
    .map((target) => `${PLATFORM_LABELS[target.platform]}: ${target.error ?? "Publishing failed"}`)
    .join("\n");

  return (
    <article
      draggable={draggable}
      onDragStart={draggable
        ? (event) => {
            event.dataTransfer.setData(DRAG_TYPE, post.id);
            event.dataTransfer.effectAllowed = "move";
          }
        : undefined}
      className={cn(
        "rounded-lg border bg-white p-2 shadow-xs",
        draggable && "cursor-grab transition-colors hover:border-pine-900/40 active:cursor-grabbing",
      )}
    >
      <div className="flex items-center gap-1.5">
        <ul className="flex items-center gap-1" aria-label="Networks">
          {postPlatforms(post).map((platform) => {
            const Icon = PLATFORM_ICONS[platform];
            return (
              <li key={platform} title={PLATFORM_LABELS[platform]}>
                <Icon className="size-3.5 text-pine-800" aria-hidden />
                <span className="sr-only">{PLATFORM_LABELS[platform]}</span>
              </li>
            );
          })}
        </ul>
        <span className="ml-auto text-[11px] font-semibold tabular-nums text-muted-foreground">
          {post.scheduled_at ? fmtTime(post.scheduled_at, timezone) : "No time"}
        </span>
      </div>

      <Link
        href={`/dashboard/social/${post.id}`}
        title={title}
        draggable={false}
        className="mt-1 block truncate text-xs font-semibold hover:underline"
      >
        {title}
      </Link>

      <div className="mt-1.5 flex items-center gap-1.5">
        <Badge variant={STATUS_VARIANT[post.status]} className="px-1.5 py-0 text-[10px]">
          {POST_STATUS_LABELS[post.status]}
        </Badge>
        {failed && (
          <span title={failureText || "Some networks failed to publish"} className="text-destructive">
            <TriangleAlert className="size-3.5" aria-hidden />
            <span className="sr-only">Publishing failed</span>
          </span>
        )}
      </div>
    </article>
  );
}
