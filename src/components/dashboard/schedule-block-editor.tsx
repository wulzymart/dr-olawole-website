"use client";

/**
 * `ScheduleBlockEditor` — admin-only editor for a week-long or month-long
 * schedule block (override layer above recurring weekly hours; day-specific
 * exceptions still win). NOT patient-facing.
 *
 * - scope "week": seven day rows; week picker snaps any date to its Monday.
 * - scope "month": one row per calendar date; `<input type="month">`.
 * - Per day: unset (omitted from `days[]`, falls through to weekly hours) /
 *   explicit closed / open with quarter-hour periods. Admin-only `note`.
 * - Optional "apply same hours to all days".
 * - Saves via `saveScheduleBlock`; deletes via `deleteScheduleBlock`.
 */
import { useId, useMemo, useState, useTransition } from "react";
import { DateTime } from "luxon";
import { toast } from "sonner";
import { Loader2, Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { deleteScheduleBlock, saveScheduleBlock } from "@/app/dashboard/actions";
import type { BlockDay, Rule, ScheduleBlock, ScheduleWindow } from "@/lib/booking/slots";

import {
  applyToAll,
  monthRange,
  toDaysPayload,
  weekRange,
  type BlockScope,
  type DayStatus,
  type ScheduleDayState,
} from "./schedule-block-editor-helpers";

// Re-export pure helpers alongside the component.
export { applyToAll, monthRange, toDaysPayload, weekRange } from "./schedule-block-editor-helpers";
export type { BlockScope, DayStatus, DayTemplate, ScheduleDayPayload, ScheduleDayState } from "./schedule-block-editor-helpers";

const DEFAULT_PERIOD: ScheduleWindow = { start_time: "09:00", end_time: "17:00" };
const UNSET_WINDOWS: ScheduleWindow[] = [];

/** A day explicitly stored in a schedule block (`BlockDay` + optional admin note). */
export interface ScheduleBlockDay extends BlockDay {
  note?: string | null;
}

export interface ScheduleBlockEditorProps {
  scope: BlockScope;
  /** Existing block to edit; `id` enables update + delete. */
  initial?: Partial<ScheduleBlock>;
  /** yyyy-MM-dd; week scope snaps to Monday, month scope snaps to the 1st. */
  defaultStartDate: string;
  /** Recurring weekly hours, shown for reference on unset days; never prefills. */
  rules?: Rule[];
  /** Explicitly-set days to prefill; days not listed fall through. */
  existingDays?: ScheduleBlockDay[];
}

interface DaySetting {
  status: DayStatus;
  windows: ScheduleWindow[];
  note: string | null;
}

const UNSET: DaySetting = { status: "unset", windows: UNSET_WINDOWS, note: null };

const hm = (t: string) => t.slice(0, 5);

const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function formatDay(date: string): string {
  return DateTime.fromISO(date, { zone: "utc" }).toFormat("cccc d LLLL yyyy"); // e.g. Monday 7 December 2026
}

function isoWeekday(date: string): number {
  return DateTime.fromISO(date, { zone: "utc" }).weekday; // ISO 1 = Monday .. 7 = Sunday
}

function copyWindows(windows: ScheduleWindow[]): ScheduleWindow[] {
  return windows.map((w) => ({ start_time: hm(w.start_time), end_time: hm(w.end_time) }));
}

/** Builds initial per-date settings; explicit closed days count as set. */
function seedSettings(days: ScheduleBlockDay[]): Record<string, DaySetting> {
  const out: Record<string, DaySetting> = {};
  for (const d of days) {
    const closed = d.is_closed || d.windows.length === 0;
    out[d.on_date] = {
      status: closed ? "closed" : "open",
      windows: closed ? [] : copyWindows(d.windows),
      note: d.note ?? null,
    };
  }
  return out;
}

/** Monday (yyyy-MM-dd) of the week containing `date`. */
function snapMonday(date: string): string {
  return weekRange(date)[0] ?? date;
}

/** `yyyy-MM` of `date`, or `yyyy-MM` passthrough. */
function snapMonth(value: string): string {
  const raw = value.trim();
  if (/^\d{4}-\d{2}$/.test(raw)) return raw;
  return monthRange(raw)[0]?.slice(0, 7) ?? raw;
}

/** Recurring weekly hours for `date`, formatted `HH:mm-HH:mm`, comma-joined. */
function usualHoursFor(date: string, rules: Rule[]): string {
  const wd = isoWeekday(date);
  const list = rules
    .filter((r) => r.weekday === wd)
    .map((r) => `${hm(r.start_time)}-${hm(r.end_time)}`)
    .sort();
  return list.join(", ");
}

export function ScheduleBlockEditor({ scope, initial, defaultStartDate, rules = [], existingDays }: ScheduleBlockEditorProps) {
  const uid = useId();
  const blockId = initial?.id;
  const [pending, start] = useTransition();

  const [weekStart, setWeekStart] = useState<string>(() =>
    snapMonday(initial?.start_date ?? defaultStartDate),
  );
  const [month, setMonth] = useState<string>(() =>
    snapMonth(initial?.start_date ?? defaultStartDate),
  );
  const [label, setLabel] = useState<string>(initial?.label ?? "");
  const [settings, setSettings] = useState<Record<string, DaySetting>>(() =>
    seedSettings(existingDays ?? initial?.days ?? []),
  );

  const dates = useMemo<string[]>(
    () => (scope === "week" ? weekRange(weekStart) : monthRange(month)),
    [scope, weekStart, month],
  );

  const dayOf = (date: string): DaySetting => settings[date] ?? UNSET;

  const setDay = (date: string, patch: Partial<DaySetting>) =>
    setSettings((all) => ({ ...all, [date]: { ...(all[date] ?? UNSET), ...patch } }));

  const setStatus = (date: string, status: DayStatus) => {
    if (status === "unset") return setDay(date, { status, windows: [] });
    if (status === "closed") return setDay(date, { status, windows: [] });
    // open: keep any existing periods; ensure at least one.
    const cur = dayOf(date);
    const windows = cur.windows.length > 0 ? cur.windows : [{ ...DEFAULT_PERIOD }];
    return setDay(date, { status, windows: copyWindows(windows) });
  };

  const updatePeriod = (date: string, index: number, patch: Partial<ScheduleWindow>) =>
    setSettings((all) => {
      const cur = all[date] ?? UNSET;
      const windows = cur.windows.map((w, i) => (i === index ? { ...w, ...patch } : w));
      return { ...all, [date]: { ...cur, windows } };
    });

  const addPeriod = (date: string) =>
    setSettings((all) => {
      const cur = all[date] ?? UNSET;
      return { ...all, [date]: { ...cur, status: "open", windows: [...cur.windows, { start_time: "18:00", end_time: "20:00" }] } };
    });

  const removePeriod = (date: string, index: number) =>
    setSettings((all) => {
      const cur = all[date] ?? UNSET;
      const windows = cur.windows.filter((_, i) => i !== index);
      // WeeklyHours mirror: clearing the last period leaves the day unset (fall-through).
      const status: DayStatus = windows.length === 0 && cur.status === "open" ? "unset" : cur.status;
      return { ...all, [date]: { ...cur, status, windows } };
    });

  const currentDays = (): ScheduleDayState[] =>
    dates.map((on_date) => {
      const s = dayOf(on_date);
      return { on_date, status: s.status, windows: copyWindows(s.windows), note: s.note };
    });

  const anySet = currentDays().some((d) => d.status !== "unset");

  const applySameHoursToAll = () => {
    const list = currentDays();
    const source = list.find((d) => d.status !== "unset") ?? list[0];
    if (!source) return;
    const next = applyToAll(list, { status: source.status, windows: source.windows });
    const map: Record<string, DaySetting> = {};
    for (const d of next) map[d.on_date] = { status: d.status, windows: d.windows, note: d.note ?? null };
    setSettings((all) => ({ ...all, ...map }));
  };

  const range = { start_date: dates[0] ?? "", end_date: dates[dates.length - 1] ?? "" };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!range.start_date || !range.end_date) {
      toast.error("Choose a valid date range.");
      return;
    }
    start(async () => {
      const r = await saveScheduleBlock({
        ...(blockId ? { id: blockId } : {}),
        scope,
        start_date: range.start_date,
        end_date: range.end_date,
        label: label.trim() ? label.trim() : null,
        days: toDaysPayload(currentDays()),
      });
      if (r.ok) toast.success(r.message ?? "Schedule block saved");
      else toast.error(r.error);
    });
  };

  const removeBlock = () => {
    if (!blockId) return;
    if (typeof window !== "undefined" && !window.confirm("Delete this schedule block? This cannot be undone.")) return;
    start(async () => {
      const r = await deleteScheduleBlock(blockId);
      if (r.ok) toast.success(r.message ?? "Schedule block deleted");
      else toast.error(r.error);
    });
  };

  return (
    <form onSubmit={submit} className="grid min-w-0 gap-6" aria-label={scope === "week" ? "Week-long schedule block" : "Month-long schedule block"}>
      {/* Admin-only; never patient-facing. */}
      <p className="text-sm text-muted-foreground">
        {scope === "week" ? "Week-long" : "Month-long"} schedule block. Only you see this; patients never see these labels or notes.
        Unset days fall through to weekly hours; explicitly closed days stay closed.
      </p>

      {/* Range picker */}
      {scope === "week" ? (
        <div className="grid min-w-0 gap-1.5 sm:max-w-xs">
          <Label htmlFor={`${uid}-week`}>Week starting (Monday)</Label>
          <Input
            id={`${uid}-week`}
            type="date"
            value={weekStart}
            disabled={pending}
            aria-label="Week starting (Monday); snaps to Monday"
            onChange={(e) => setWeekStart(snapMonday(e.target.value))}
          />
        </div>
      ) : (
        <div className="grid min-w-0 gap-1.5 sm:max-w-xs">
          <Label htmlFor={`${uid}-month`}>Month</Label>
          <Input
            id={`${uid}-month`}
            type="month"
            value={month}
            disabled={pending}
            aria-label="Month; first and last day are derived automatically"
            onChange={(e) => setMonth(snapMonth(e.target.value))}
          />
        </div>
      )}

      {/* Admin-only label */}
      <div className="grid min-w-0 gap-1.5 sm:max-w-md">
        <Label htmlFor={`${uid}-label`}>Label (only you see it)</Label>
        <Input
          id={`${uid}-label`}
          value={label}
          maxLength={160}
          disabled={pending}
          placeholder={scope === "week" ? "Conference week, public holiday" : "Holiday month, reduced hours"}
          onChange={(e) => setLabel(e.target.value)}
        />
      </div>

      {/* Optional apply-same-hours-to-all */}
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-dashed p-4">
        <Button type="button" variant="outline" size="sm" disabled={pending || !anySet} onClick={applySameHoursToAll}>
          Apply same hours to all days
        </Button>
        <span className="text-sm text-muted-foreground">
          Copies the first set day&apos;s status and periods onto every day in this {scope}. Unset days stay fall-through unless applied.
        </span>
      </div>

      {/* Day rows (WeeklyHours style) */}
      <div className="grid gap-1">
        {dates.map((date, index) => (
          <DayRow
            key={date}
            uid={uid}
            date={date}
            name={scope === "week" ? DAY_NAMES[isoWeekday(date) - 1] ?? formatDay(date) : `Day ${index + 1}`}
            fullLabel={formatDay(date)}
            setting={dayOf(date)}
            usual={usualHoursFor(date, rules)}
            disabled={pending}
            onStatus={(s) => setStatus(date, s)}
            onPeriod={(i, patch) => updatePeriod(date, i, patch)}
            onAddPeriod={() => addPeriod(date)}
            onRemovePeriod={(i) => removePeriod(date, i)}
            onNote={(note) => setDay(date, { note: note.trim() ? note : null })}
          />
        ))}
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-3 pt-2">
        <Button type="submit" disabled={pending}>
          {pending ? <Loader2 className="animate-spin" aria-hidden /> : null} Save schedule block
        </Button>
        {blockId ? (
          <Button type="button" variant="destructive" disabled={pending} onClick={removeBlock}>
            <Trash2 aria-hidden /> Delete schedule block
          </Button>
        ) : null}
      </div>
    </form>
  );
}

interface DayRowProps {
  uid: string;
  date: string;
  name: string;
  fullLabel: string;
  setting: DaySetting;
  usual: string;
  disabled: boolean;
  onStatus: (s: DayStatus) => void;
  onPeriod: (index: number, patch: Partial<ScheduleWindow>) => void;
  onAddPeriod: () => void;
  onRemovePeriod: (index: number) => void;
  onNote: (note: string) => void;
}

function DayRow({ uid, date, name, fullLabel, setting, usual, disabled, onStatus, onPeriod, onAddPeriod, onRemovePeriod, onNote }: DayRowProps) {
  const { status, windows, note } = setting;
  const custom = status !== "unset";
  const closed = status === "closed";
  const customId = `${uid}-custom-${date}`;
  const closedId = `${uid}-closed-${date}`;
  const noteId = `${uid}-note-${date}`;

  return (
    <div data-day={date} className="grid min-w-0 gap-3 border-b py-4 last:border-0 sm:grid-cols-[11rem_1fr] sm:items-start">
      {/* Day label + custom switch */}
      <div className="flex min-w-0 items-center gap-3">
        <Switch
          id={customId}
          checked={custom}
          disabled={disabled}
          aria-label={`${name} custom hours`}
          onCheckedChange={(on) => onStatus(on ? "open" : "unset")}
        />
        <Label htmlFor={customId} className="min-w-0 text-base">
          <span className="sm:hidden">{fullLabel}</span>
          <span className="hidden sm:inline">{name}</span>
        </Label>
      </div>

      <div className="grid min-w-0 gap-2">
        {!custom ? (
          <p className="py-1.5 text-sm text-muted-foreground">
            Not set — falls through to {usual ? <>usual weekly hours <span className="font-medium">{usual}</span></> : "weekly hours"}.
          </p>
        ) : (
          <>
            {/* Closed vs open */}
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <Switch
                id={closedId}
                checked={closed}
                disabled={disabled}
                aria-label={`${name} closed all day`}
                onCheckedChange={(on) => onStatus(on ? "closed" : "open")}
              />
              <Label htmlFor={closedId} className="font-normal">Closed all day</Label>
            </div>

            {!closed ? (
              <>
                {windows.map((w, i) => (
                  <div key={i} className="flex min-w-0 flex-wrap items-center gap-2">
                    <Input
                      type="time"
                      step={900}
                      disabled={disabled}
                      aria-label={`${name} period ${i + 1} start`}
                      value={hm(w.start_time)}
                      onChange={(e) => onPeriod(i, { start_time: e.target.value })}
                      className="w-32 max-w-full"
                      required
                    />
                    <span aria-hidden className="text-muted-foreground">to</span>
                    <Input
                      type="time"
                      step={900}
                      disabled={disabled}
                      aria-label={`${name} period ${i + 1} end`}
                      value={hm(w.end_time)}
                      onChange={(e) => onPeriod(i, { end_time: e.target.value })}
                      className="w-32 max-w-full"
                      required
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={disabled}
                      aria-label={`Remove period ${i + 1} on ${name}`}
                      onClick={() => onRemovePeriod(i)}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                ))}
                <Button type="button" variant="ghost" size="sm" className="w-fit" disabled={disabled} onClick={onAddPeriod}>
                  <Plus aria-hidden /> Add another period
                </Button>
              </>
            ) : null}

            {/* Admin-only per-day note; never patient-facing. */}
            <div className="grid min-w-0 max-w-md gap-1.5 pt-1">
              <Label htmlFor={noteId} className="font-normal text-muted-foreground">Note for this day (only you see it)</Label>
              <Input
                id={noteId}
                value={note ?? ""}
                maxLength={160}
                disabled={disabled}
                placeholder="Optional"
                onChange={(e) => onNote(e.target.value)}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default ScheduleBlockEditor;
