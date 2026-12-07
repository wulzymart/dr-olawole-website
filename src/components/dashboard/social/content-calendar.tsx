"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DateTime } from "luxon";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Loader2, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { rescheduleTarget } from "@/app/dashboard/social/actions";
import {
  dropTime,
  groupPostsByDay,
  queueForDay,
  unscheduledPosts,
  type CalendarPost,
  type CalendarView,
  type DayQueueSlot,
} from "@/lib/social/calendar";
import { PLATFORM_LABELS } from "@/lib/social/platforms";
import type { Occupied, Slot } from "@/lib/social/queue";
import { PLATFORMS, type Platform, type PostStatus } from "@/lib/social/types";
import { cn } from "@/lib/utils";
import { DRAG_TYPE, POST_STATUS_LABELS, PostCard } from "./post-card";

const CALENDAR_PATH = "/dashboard/social";
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const ALL = "all";

interface Move {
  targetId: string;
  from: string;
  to: string;
}

function DayCell({
  date,
  timezone,
  today,
  posts,
  queue,
  onDropPost,
  tall = false,
}: {
  date: string;
  timezone: string;
  today: string;
  posts: CalendarPost[];
  queue: DayQueueSlot[];
  onDropPost: (postId: string, day: string) => void;
  tall?: boolean;
}) {
  const [over, setOver] = useState(false);
  const local = DateTime.fromISO(date, { zone: timezone });

  return (
    <div
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        const id = event.dataTransfer.getData(DRAG_TYPE);
        if (id) onDropPost(id, date);
      }}
      aria-label={local.toFormat("cccc d LLLL")}
      className={cn(
        "flex min-h-28 flex-col gap-1 rounded-xl border bg-white p-2 transition-colors",
        tall && "min-h-48",
        over && "border-pine-700 bg-mint-50 ring-2 ring-pine-900/10",
        !over && date === today && "border-coral-400/70",
      )}
    >
      <div className="flex items-center justify-between">
        <span
          className={cn(
            "text-xs font-bold tabular-nums",
            date === today && "grid size-5 place-items-center rounded-full bg-coral-400 text-pine-950",
          )}
        >
          {local.day}
        </span>
        {tall && <span className="text-[10px] font-semibold uppercase text-muted-foreground">{local.toFormat("ccc")}</span>}
        {posts.length > 0 && <span className="text-[10px] text-muted-foreground">{posts.length}</span>}
      </div>

      {queue.length > 0 && (
        <p className="truncate text-[10px] text-muted-foreground" title="Queue slots for this day: time and posts used / capacity">
          {queue.map((slot) => `${slot.time} ${slot.used}/${slot.capacity}`).join(" · ")}
        </p>
      )}

      <div className="grid gap-1">
        {posts.map((post) => (
          <PostCard key={post.id} post={post} timezone={timezone} draggable />
        ))}
      </div>
    </div>
  );
}

/**
 * The studio calendar: month, week and list layouts over the posts the page
 * loaded, with filters and drag-to-reschedule on the day grids.
 */
export function ContentCalendar({
  posts,
  timezone,
  view,
  anchor,
  today,
  slots,
  occupied,
}: {
  posts: CalendarPost[];
  timezone: string;
  view: CalendarView;
  anchor: string;
  today: string;
  slots: Slot[];
  occupied: Occupied[];
}) {
  const router = useRouter();
  const [platform, setPlatform] = useState<typeof ALL | Platform>(ALL);
  const [status, setStatus] = useState<typeof ALL | PostStatus>(ALL);
  const [pending, start] = useTransition();

  const anchorDate = DateTime.fromISO(anchor, { zone: timezone });
  const label = view === "day"
    ? anchorDate.toFormat("cccc d LLLL yyyy")
    : view === "week"
      ? `${anchorDate.startOf("week").toFormat("d LLL")} – ${anchorDate.endOf("week").toFormat("d LLL yyyy")}`
      : anchorDate.toFormat("LLLL yyyy");

  function navigate(nextView: CalendarView, nextAnchor: string) {
    router.push(`${CALENDAR_PATH}?view=${nextView}&d=${nextAnchor}`);
  }

  function step(direction: 1 | -1) {
    const shifted = view === "day"
      ? anchorDate.plus({ days: direction })
      : view === "week"
        ? anchorDate.plus({ days: 7 * direction })
        : anchorDate.plus({ months: direction });
    navigate(view, shifted.toISODate()!);
  }

  const filtered = posts.filter((post) =>
    (platform === ALL || post.targets.some((target) => target.platform === platform))
    && (status === ALL || post.status === status));
  const byDay = groupPostsByDay(filtered, timezone);
  const unscheduled = unscheduledPosts(filtered);
  const postById = new Map(filtered.map((post) => [post.id, post]));
  const dayPosts = (day: string): CalendarPost[] =>
    (byDay[day] ?? []).flatMap((entry) => {
      const post = postById.get(entry.id);
      return post ? [post] : [];
    });

  function undo(moves: Move[]) {
    void (async () => {
      const results = await Promise.all(
        moves.map((move) => rescheduleTarget({ targetId: move.targetId, scheduledAt: move.from })),
      );
      const failure = results.find((result) => !result.ok);
      if (failure && !failure.ok) toast.error(failure.error);
      else toast.success("Move undone");
      router.refresh();
    })();
  }

  function movePost(postId: string, day: string) {
    if (pending) return;
    const post = posts.find((item) => item.id === postId);
    if (!post) return;
    const movable = post.targets.filter(
      (target) => target.scheduled_at && (target.status === "scheduled" || target.status === "draft"),
    );
    if (movable.length === 0) {
      toast.error("This post has no scheduled targets to move.");
      return;
    }

    const moves: Move[] = movable.map((target) => ({
      targetId: target.id,
      from: target.scheduled_at!,
      to: dropTime(
        { platform: target.platform, accountId: target.accountId, scheduled_at: target.scheduled_at },
        day,
        timezone,
        slots,
        occupied,
      ),
    }));

    start(async () => {
      const results = await Promise.all(
        moves.map((move) => rescheduleTarget({ targetId: move.targetId, scheduledAt: move.to })),
      );
      const failure = results.find((result) => !result.ok);
      if (failure && !failure.ok) {
        toast.error(failure.error);
        router.refresh();
        return;
      }
      toast.success(`Moved to ${DateTime.fromISO(day, { zone: timezone }).toFormat("ccc d LLL")}`, {
        action: { label: "Undo", onClick: () => undo(moves) },
      });
      router.refresh();
    });
  }

  const monthStart = anchorDate.startOf("month");
  const lead = (monthStart.weekday + 6) % 7; // Monday-first offset
  const monthLength = monthStart.daysInMonth ?? 30;
  const weekStart = anchorDate.startOf("week");
  const listDays = Object.entries(byDay)
    .filter(([day]) => view !== "day" || day === anchor)
    .sort(([a], [b]) => a.localeCompare(b));

  const empty = filtered.length === 0;

  return (
    <section aria-label="Content calendar" className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Tabs value={view} onValueChange={(value) => navigate(value as CalendarView, anchor)}>
          <TabsList>
            <TabsTrigger value="month">Month</TabsTrigger>
            <TabsTrigger value="week">Week</TabsTrigger>
            <TabsTrigger value="day">Day</TabsTrigger>
            <TabsTrigger value="list">List</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" aria-label="Previous" onClick={() => step(-1)}>
            <ChevronLeft />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Next" onClick={() => step(1)}>
            <ChevronRight />
          </Button>
          <Button variant="outline" size="sm" onClick={() => navigate(view, today)}>Today</Button>
        </div>
        <p className="font-display text-lg font-semibold">{label}</p>
        {pending && (
          <span role="status" className="flex items-center gap-1 text-xs text-muted-foreground">
            <Loader2 className="size-3 animate-spin" /> Saving…
          </span>
        )}
        <Button asChild variant="coral" size="sm" className="ml-auto">
          <Link href="/dashboard/social/new"><Plus /> Add post</Link>
        </Button>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="calendar-platform" className="text-xs">Network</Label>
          <Select value={platform} onValueChange={(value) => setPlatform(value as typeof ALL | Platform)}>
            <SelectTrigger id="calendar-platform" className="h-10 w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All networks</SelectItem>
              {PLATFORMS.map((item) => (
                <SelectItem key={item} value={item}>{PLATFORM_LABELS[item]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="calendar-status" className="text-xs">Status</Label>
          <Select value={status} onValueChange={(value) => setStatus(value as typeof ALL | PostStatus)}>
            <SelectTrigger id="calendar-status" className="h-10 w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Any status</SelectItem>
              {(Object.entries(POST_STATUS_LABELS) as [PostStatus, string][]).map(([value, text]) => (
                <SelectItem key={value} value={value}>{text}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="ml-auto text-xs text-muted-foreground">Times in {timezone.replace("_", " ")}</p>
      </div>

      {empty ? (
        <div className="rounded-xl border border-dashed p-10 text-center">
          <p className="font-display text-lg font-semibold">Nothing on the calendar</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {posts.length === 0 ? "Write a post and schedule it to see it here." : "No post matches these filters."}
          </p>
          <Button asChild className="mt-4">
            <Link href="/dashboard/social/new"><Plus /> Add post</Link>
          </Button>
        </div>
      ) : view === "month" ? (
        <div className="overflow-x-auto">
          <div className="grid min-w-[44rem] grid-cols-7 gap-1.5">
            {WEEKDAYS.map((day) => (
              <div key={day} className="text-center text-xs font-semibold text-muted-foreground" aria-hidden>
                {day}
              </div>
            ))}
            {Array.from({ length: lead }).map((_, index) => <div key={`lead-${index}`} aria-hidden />)}
            {Array.from({ length: monthLength }).map((_, index) => {
              const day = monthStart.plus({ days: index }).toISODate()!;
              return (
                <DayCell
                  key={day}
                  date={day}
                  timezone={timezone}
                  today={today}
                  posts={dayPosts(day)}
                  queue={queueForDay(slots, occupied, day, timezone)}
                  onDropPost={movePost}
                />
              );
            })}
          </div>
        </div>
      ) : view === "week" ? (
        <div className="grid gap-2 md:grid-cols-7">
          {Array.from({ length: 7 }).map((_, index) => {
            const day = weekStart.plus({ days: index }).toISODate()!;
            return (
              <DayCell
                key={day}
                date={day}
                timezone={timezone}
                today={today}
                posts={dayPosts(day)}
                queue={queueForDay(slots, occupied, day, timezone)}
                onDropPost={movePost}
                tall
              />
            );
          })}
        </div>
      ) : (
        <div className="grid gap-5">
          {listDays.map(([day, entries]) => (
            <section key={day} className="grid gap-2">
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
                {DateTime.fromISO(day, { zone: timezone }).toFormat("cccc d LLLL")}
                {day === today && <Badge variant="coral">Today</Badge>}
              </h3>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {entries.flatMap((entry) => {
                  const post = postById.get(entry.id);
                  return post ? [<PostCard key={post.id} post={post} timezone={timezone} />] : [];
                })}
              </div>
            </section>
          ))}
          {unscheduled.length > 0 && (
            <section aria-label="Unscheduled posts" className="grid gap-2">
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
                Unscheduled <Badge variant="muted">{unscheduled.length}</Badge>
              </h3>
              <p className="text-xs text-muted-foreground">
                Drafts with no time yet. Open one to schedule it.
              </p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {unscheduled.map((post) => <PostCard key={post.id} post={post} timezone={timezone} />)}
              </div>
            </section>
          )}
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Drag a post onto another day to reschedule it. It keeps its time and snaps into a free queue slot when one is open.
      </p>
    </section>
  );
}
