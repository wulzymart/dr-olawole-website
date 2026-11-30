"use client";

import { useState, useTransition } from "react";
import { DateTime } from "luxon";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { saveDateHours } from "@/app/dashboard/actions";
import type { DaySummary } from "@/lib/booking/calendar";
import { cn } from "@/lib/utils";

function spanLabel(windows: DaySummary["windows"]) {
  if (windows.length === 0) return "Closed";
  return windows.map((w) => `${w.start_time}–${w.end_time}`).join(", ");
}

function DayDetail({ day, tz }: { day: DaySummary; tz: string }) {
  const [pending, start] = useTransition();
  const [closed, setClosed] = useState(day.windows.length === 0);
  const [windows, setWindows] = useState(
    day.windows.length ? day.windows.map((w) => ({ ...w })) : [{ start_time: "09:00", end_time: "17:00" }],
  );

  const rows: { time: string; label: string; booking?: DaySummary["bookings"][number] }[] = [];
  const byStart = new Map(day.bookings.map((b) => [DateTime.fromISO(b.start_at).setZone(tz).toFormat("HH:mm"), b]));
  day.windows.forEach((w, wi) => {
    let t = DateTime.fromISO(`${day.date}T${w.start_time}`, { zone: tz });
    const end = DateTime.fromISO(`${day.date}T${w.end_time}`, { zone: tz });
    let guard = 0;
    while (t < end && guard++ < 96) {
      const key = t.toFormat("HH:mm");
      const booking = byStart.get(key);
      if (booking) {
        rows.push({ time: key, label: `${key} ${booking.patient_name} (${booking.duration_minutes} min)`, booking });
        t = DateTime.fromISO(booking.end_at).setZone(tz);
      } else {
        rows.push({ time: key, label: `${key} Free` });
        t = t.plus({ minutes: 15 });
      }
    }
    if (wi < day.windows.length - 1) rows.push({ time: "", label: "— break —" });
  });

  const save = () =>
    start(async () => {
      const r = await saveDateHours({ on_date: day.date, is_closed: closed, windows: closed ? [] : windows, note: null });
      r.ok ? toast.success(r.message ?? "Saved") : toast.error(r.error);
    });

  return (
    <div className="border-t bg-white p-4 sm:p-5">
      {day.windows.length === 0 && day.bookings.length === 0 ? (
        <p className="text-sm text-muted-foreground">Closed. Set hours below to open this date.</p>
      ) : (
        <ul className="grid gap-1.5">
          {rows.map((r, i) =>
            r.time === "" ? (
              <li key={i} className="py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{r.label}</li>
            ) : r.booking ? (
              <li key={i} className="flex items-center justify-between gap-3 rounded-lg bg-pine-900 px-3 py-2 text-sm text-cream">
                <span className="font-semibold tabular-nums">{r.time}</span>
                <span className="min-w-0 flex-1 truncate">{r.booking.patient_name} · {r.booking.duration_minutes} min · {r.booking.status.replace("_", " ")}</span>
              </li>
            ) : (
              <li key={i} className="flex items-center gap-3 rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
                <span className="font-semibold tabular-nums">{r.time}</span>
                <span>Free</span>
              </li>
            ),
          )}
        </ul>
      )}

      {!day.isPast && (
        <form
          className="mt-4 grid gap-3 rounded-2xl border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <div className="flex items-center gap-2.5">
            <Switch id={`closed-${day.date}`} checked={closed} onCheckedChange={setClosed} aria-label={`Closed on ${day.date}`} />
            <Label htmlFor={`closed-${day.date}`} className="font-normal">Closed this date</Label>
          </div>
          {!closed && (
            <div className="grid gap-2">
              {windows.map((w, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <Input type="time" step={900} aria-label="Window start" value={w.start_time} onChange={(e) => setWindows((all) => all.map((x, xi) => (xi === i ? { ...x, start_time: e.target.value } : x)))} className="w-32" required />
                  <span aria-hidden className="text-muted-foreground">to</span>
                  <Input type="time" step={900} aria-label="Window end" value={w.end_time} onChange={(e) => setWindows((all) => all.map((x, xi) => (xi === i ? { ...x, end_time: e.target.value } : x)))} className="w-32" required />
                  <Button type="button" variant="ghost" size="icon" aria-label="Remove this window" onClick={() => setWindows((all) => all.filter((_, xi) => xi !== i))}>
                    <Trash2 />
                  </Button>
                </div>
              ))}
              <Button type="button" variant="ghost" size="sm" className="w-fit" onClick={() => setWindows((all) => [...all, { start_time: "18:00", end_time: "20:00" }])}>
                <Plus /> Add another window
              </Button>
              <p className="text-xs text-muted-foreground">Times snap to 15 minutes. Replaces your weekly hours on this date only.</p>
            </div>
          )}
          <Button type="submit" className="w-fit" disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : null} Save this date
          </Button>
        </form>
      )}
      {day.isPast && <p className="mt-3 text-xs text-muted-foreground">Past days are view-only.</p>}
    </div>
  );
}

export function ScheduleCalendar({ days, tz, monthLabel, month }: { days: DaySummary[]; tz: string; monthLabel: string; month: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const prev = DateTime.fromISO(`${month}-01`, { zone: tz }).minus({ months: 1 }).toFormat("yyyy-MM");
  const next = DateTime.fromISO(`${month}-01`, { zone: tz }).plus({ months: 1 }).toFormat("yyyy-MM");
  const first = DateTime.fromISO(`${month}-01`, { zone: tz });
  const lead = (first.weekday + 6) % 7; // Monday-first offset

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <h3 className="font-display text-xl font-semibold">{monthLabel}</h3>
        <div className="flex gap-1">
          <Button asChild variant="ghost" size="icon" aria-label="Previous month">
            <a href={`?m=${prev}`}><ChevronLeft /></a>
          </Button>
          <Button asChild variant="ghost" size="icon" aria-label="Next month">
            <a href={`?m=${next}`}><ChevronRight /></a>
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold text-muted-foreground" aria-hidden>
        {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
          <div key={i} className="py-1">{d}</div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: lead }).map((_, i) => (
          <div key={`lead-${i}`} />
        ))}
        {days.map((d) => {
          const dayNum = Number(d.date.slice(8));
          const expanded = open === d.date;
          const booked = d.bookings.length;
          const free = d.freeStarts.length;
          return (
            <div key={d.date} className={cn("col-span-7 sm:col-span-1", expanded && "sm:col-span-7")}>
              <button
                type="button"
                onClick={() => setOpen(expanded ? null : d.date)}
                aria-expanded={expanded}
                className={cn(
                  "flex w-full flex-col items-start gap-0.5 rounded-xl border bg-white p-2 text-left transition-colors hover:border-pine-700 sm:min-h-24",
                  expanded && "border-pine-900",
                  d.isPast && "opacity-70",
                )}
              >
                <span className="text-sm font-bold tabular-nums">{dayNum}</span>
                <span className="hidden text-[11px] leading-tight text-muted-foreground sm:block">{spanLabel(d.windows)}</span>
                <span className="hidden text-[11px] leading-tight tabular-nums sm:block">
                  {d.windows.length === 0 ? "—" : `${booked} booked · ${free} free`}
                </span>
                <span className="text-[11px] leading-tight sm:hidden">
                  {d.windows.length === 0 ? "Closed" : `${booked}/${booked + free}`}
                </span>
              </button>
              {expanded && <DayDetail day={d} tz={tz} />}
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-sm text-muted-foreground">Times in {tz.replace("_", " ")}. Tap a day to see its timeline and set hours.</p>
    </div>
  );
}
