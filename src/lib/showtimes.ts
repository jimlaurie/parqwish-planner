// ==================== SHOWTIMES ====================
// Placing a show on the Preview timeline. shows.json lists each show's start
// times, or the windows a roaming show or character appears in, for ONE day:
// the day they were synced from ThemeParks.wiki, which only publishes the
// current day. The Planner reads that file live each day (park-data.ts),
// falling back to its deploy's copy. For another day it uses the weekday guide
// the sync publishes from its private history (showtimeGuide.json): the latest
// same weekday's times and how many of the last six matched (a show can be off
// midweek). Either way they're a guide, so the timeline suggests
// them (snapping a drop to one, marking slots, chips in the edit dialog) and
// never blocks other times. Pure functions; the data comes from
// park-data.ts via use-show-schedules.ts.

import { formatTime12 } from "@/lib/time-format";
import { parkDate } from "@/lib/dates";

export interface ShowSchedule {
  /** Start times, "HH:MM" (24-hour, park time). */
  times: string[];
  /** Windows the show performs in, for roaming shows and characters. */
  ranges: Array<{ start: string; end: string }>;
  /** Minutes, when known. */
  duration?: number;
}

/** A timeline slot's mark while a show is being dragged. */
export interface SlotMark {
  kind: "time" | "window";
  /** Shown on the slot: "1:10 PM", or the window "8:00 AM – 5:15 PM" on its first slot. */
  label?: string;
}

const SLOT_MINUTES = 30;

function toMinutes(time: string): number {
  const [hh, mm] = time.split(":").map(Number);
  return hh * 60 + mm;
}

function toTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** The 30-minute timeline slot a time falls in: "13:10" → "13:00". */
export function slotOf(time: string): string {
  const m = toMinutes(time);
  return toTime(m - (m % SLOT_MINUTES));
}

export function hasShowtimes(s: ShowSchedule | null | undefined): s is ShowSchedule {
  return !!s && (s.times.length > 0 || s.ranges.length > 0);
}

/** The first listed start time inside a slot, or null: dropping a 1:10 show on 1:00 gives 1:10. */
export function showtimeInSlot(s: ShowSchedule | null | undefined, slot: string): string | null {
  if (!s) return null;
  return s.times.find((t) => slotOf(t) === slot) ?? null;
}

/** True when a time is a listed start time or inside a listed window. */
export function isListedShowtime(s: ShowSchedule, time: string): boolean {
  if (s.times.includes(time)) return true;
  const m = toMinutes(time);
  return s.ranges.some((r) => m >= toMinutes(r.start) && m < toMinutes(r.end));
}

/** Which timeline slots to mark while this show is dragged. */
export function slotMarks(s: ShowSchedule): Record<string, SlotMark> {
  const marks: Record<string, SlotMark> = {};
  for (const r of s.ranges) {
    const start = toMinutes(r.start);
    const end = toMinutes(r.end);
    for (let m = start - (start % SLOT_MINUTES); m < end; m += SLOT_MINUTES) {
      marks[toTime(m)] ??= { kind: "window" };
    }
    marks[slotOf(r.start)] = { kind: "window", label: `${formatTime12(r.start)} – ${formatTime12(r.end)}` };
  }
  for (const t of s.times) {
    const slot = slotOf(t);
    const prev = marks[slot]?.kind === "time" ? marks[slot].label : undefined;
    marks[slot] = { kind: "time", label: prev ? `${prev}, ${formatTime12(t)}` : formatTime12(t) };
  }
  return marks;
}

/** "Oct 13" for a YYYY-MM-DD date. */
function shortDate(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** The park-time (Pacific) date an ISO sync time falls on. */
export function syncDay(syncedAt: string | null): string | null {
  if (!syncedAt) return null;
  const d = new Date(syncedAt);
  return isNaN(d.getTime()) ? null : parkDate(d);
}

/**
 * What the listed showtimes are worth for the day being planned: the real
 * schedule when it's the day they were synced, otherwise a guide.
 */
export function showtimesNote(s: ShowSchedule | null | undefined, day: string | null, syncedOn: string | null): string {
  const listed = hasShowtimes(s);
  if (!syncedOn) return listed ? "Listed showtimes can change. Check closer to your visit." : "No showtimes listed.";
  if (day === syncedOn) return listed ? `Showtimes for ${shortDate(day)}.` : `No showtimes listed for ${shortDate(day)}.`;
  return listed
    ? `Showtimes as of ${shortDate(syncedOn)}. They can change, so check closer to your visit.`
    : `No showtimes listed as of ${shortDate(syncedOn)}. Check closer to your visit.`;
}

// ==================== WEEKDAY GUIDE ====================

/** One show on a weekday in showtimeGuide.json: the latest day's times or windows, and how many of the recorded days had exactly those. */
interface GuideEntry {
  t?: string[];
  r?: Array<{ s: string; e: string }>;
  same: number;
}

/** One weekday: its latest recorded day, how many days are recorded (at most six), and its shows. */
export interface WeekdayGuide {
  latest: string;
  of: number;
  /** A show left out wasn't on the schedule on any of the days. */
  shows: Record<string, GuideEntry>;
}

/** showtimeGuide.json (dland-wishes functions/showtimeHistory.js › buildGuide), keyed by weekday, "0" (Sunday) to "6". */
export interface ShowtimeGuide {
  weekdays: Record<string, WeekdayGuide>;
}

/** A show's times for the day being planned, and what they're based on. */
export interface ShowGuess {
  schedule: ShowSchedule;
  note: string;
}

const CHECK_LATER = "They can change, so check closer to your visit.";

function weekdayName(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString("en-US", { weekday: "long" });
}

function fromEntry(entry: GuideEntry | undefined, duration?: number): ShowSchedule {
  return {
    times: entry?.t ?? [],
    ranges: (entry?.r ?? []).map((x) => ({ start: x.s, end: x.e })),
    duration,
  };
}

/** The guide for `day`'s weekday, or null when none of that weekday is recorded. */
function weekdayGuide(guide: ShowtimeGuide, day: string): WeekdayGuide | null {
  return guide.weekdays[String(new Date(`${day}T12:00:00`).getDay())] ?? null;
}

/** " (the same on the last 3 Tuesdays)", or "" when there's only one to go by. */
function agreement(same: number, of: number, weekday: string): string {
  if (of < 2) return "";
  return same === of ? ` (the same on the last ${of} ${weekday}s)` : ` (the same on ${same} of the last ${of} ${weekday}s)`;
}

/**
 * A show's times for `day`: the day's own (synced today, or the latest of its
 * weekday in the guide), else the latest same weekday in the guide, else the
 * latest sync as a rough guide.
 */
export function showtimesForDay(
  id: string,
  latest: ShowSchedule,
  day: string | null,
  syncedOn: string | null,
  guide: ShowtimeGuide | null,
): ShowGuess {
  if (!day || day === syncedOn || !guide) return { schedule: latest, note: showtimesNote(latest, day, syncedOn) };
  const week = weekdayGuide(guide, day);
  if (!week) return { schedule: latest, note: showtimesNote(latest, day, syncedOn) };
  const entry = week.shows[id];
  const pick = entry && (entry.t?.length || entry.r?.length) ? entry : undefined;
  const schedule = fromEntry(pick, latest.duration);
  if (day === week.latest) return { schedule, note: showtimesNote(schedule, day, day) };

  const same = entry?.same ?? week.of;
  const weekday = weekdayName(day);
  const when = `${weekday}, ${shortDate(week.latest)}`;
  const note = hasShowtimes(schedule)
    ? `Showtimes from ${when}${agreement(same, week.of, weekday)}. ${CHECK_LATER}`
    : same === week.of && same > 1
      ? `Not on the schedule on the last ${same} ${weekday}s. ${CHECK_LATER}`
      : `Not on the schedule on ${when}${agreement(same, week.of, weekday)}. ${CHECK_LATER}`;
  return { schedule, note };
}
