// ==================== ITEM DATES ACROSS DAYS ====================
// What an item's dates (item-dates.ts) mean for a trip or a single day of
// one: hidden when it's there on none of the days, labelled when it's there
// on some ("Closed Feb 2–5 of your trip"), and worth a word on its last day
// (dland-wishes docs/seasonal-and-events-design.md §2, "What people see").
// Pure rules, no I/O. Kept identical in both repos' shared/.

import {
  availabilityLabel, availabilityOn, dayNumber, dayRange, dayText, usableEntries,
  type ItemAvailability, type ItemDateEntry,
} from "./item-dates";

// ==================== TYPES ====================

export interface DaysAvailability {
  /** "unavailable": on none of the days. "dimmed": at best on days whose dates aren't announced. */
  state: ItemAvailability["state"];
  /** What to say, in day order; empty when there's nothing to say. */
  labels: string[];
  /** Whether it's a warning (not there on one of the days, or no reopening date) rather than something worth knowing. */
  warn: boolean;
}

interface DayState { date: string; now: ItemAvailability }

/** Days that follow each other with the same answer. */
interface Stretch extends DayState { last: string; before: DayState | null; after: DayState | null }

const AVAILABLE: ItemAvailability = { state: "available", reason: null, entry: null };

// ==================== DAYS ====================

function nextDay(date: string): string {
  // A day number is a UTC midnight, so its UTC parts are the date in any time zone
  const next = new Date(((dayNumber(date) ?? 0) + 1) * 86_400_000);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${next.getUTCFullYear()}-${two(next.getUTCMonth() + 1)}-${two(next.getUTCDate())}`;
}

function stretchesOf(days: DayState[]): Stretch[] {
  const stretches: Stretch[] = [];
  days.forEach((day, i) => {
    const current = stretches[stretches.length - 1];
    const same = current && current.now.state === day.now.state && current.now.reason === day.now.reason && nextDay(current.last) === day.date;
    if (same) current.last = day.date;
    else stretches.push({ ...day, last: day.date, before: days[i - 1] ?? null, after: null });
    stretches[stretches.length - 1].after = days[i + 1] ?? null;
  });
  return stretches;
}

// ==================== WORDING ====================

// A trip's own days need no year
const tripDay = (day: DayState) => dayText(day.date, day.date);
const tripDays = (gap: Stretch) => dayRange(gap.date, gap.last, gap.last);
const isThere = (day: DayState | null) => !!day && day.now.state === "available";

/** Days in a trip when an item that's there on others isn't. */
function gapLabel(gap: Stretch, today: string): string {
  const { reason } = gap.now;
  if (reason === "retired" && isThere(gap.before)) return `Last day ${tripDay(gap.before!)}`;
  if (reason === "out-of-season") {
    if (isThere(gap.before) && !gap.after) return `Last day ${tripDay(gap.before!)}`;
    if (isThere(gap.after) && !gap.before) return `Starts ${tripDay(gap.after!)}`;
    return `Not running ${tripDays(gap)} of your trip`;
  }
  if (reason === "refurbishment") return `Closed ${tripDays(gap)} of your trip`;
  return availabilityLabel(gap.now, today);
}

/** On none of the days: why. */
function awayLabel(days: DayState[], today: string): string {
  const { now } = days[0];
  if (now.reason === "out-of-season" && days.length > 1) return "Out of season for your trip";
  return availabilityLabel(now, today);
}

/** "Last day Jan 10" when it's there on the last of the days and gone the day after, for good or for the season. */
function lastDayLabel(dates: ItemDateEntry[], days: DayState[], today: string): string {
  const last = days[days.length - 1];
  if (!isThere(last)) return "";
  const after = availabilityOn(dates, nextDay(last.date), today);
  const gone = after?.reason === "retired" || after?.reason === "out-of-season";
  return gone ? `Last day ${tripDay(last)}` : "";
}

// ==================== RULES ====================

/**
 * Whether an item is there on the days being planned (one day, or a trip's),
 * as known on `today`. Days before today don't count: what's over is kept as
 * it was. Null when there's nothing to go by: no usable dates, or every day is
 * past. `runsToday` is live data saying it's running, which wins for today.
 */
export function availabilityOver(
  dates: ItemDateEntry[] | null | undefined, days: string[], today: string, runsToday = false,
): DaysAvailability | null {
  const states: DayState[] = [];
  for (const date of days) {
    if (date < today) continue;
    const now = availabilityOn(dates, date, today);
    if (!now) return null;
    states.push({ date, now: runsToday && date === today ? AVAILABLE : now });
  }
  if (states.length === 0) return null;
  if (states.every((d) => d.now.state === "unavailable")) {
    return { state: "unavailable", labels: [awayLabel(states, today)], warn: true };
  }
  const labels = stretchesOf(states).map((s) => (s.now.state === "unavailable" ? gapLabel(s, today) : availabilityLabel(s.now, today)));
  labels.push(lastDayLabel(dates ?? [], states, today));
  return {
    state: states.some((d) => d.now.state === "available") ? "available" : "dimmed",
    labels: [...new Set(labels.filter(Boolean))],
    warn: states.some((d) => d.now.state === "unavailable" || d.now.reason === "no-reopening-date"),
  };
}

/** One entry in words, for a list of an item's dates: "Runs Nov 13–Jan 6", "Last day Jan 10". */
export function entryText(entry: ItemDateEntry, today: string): string {
  const { status, begin, end } = entry;
  if (status === "retired") return end ? `Last day ${dayText(end, today)}` : "Closed for good";
  if (status === "opening-soon") return begin ? `Expected to open ${dayText(begin, today)}` : "Opening date not announced";
  if (status === "refurbishment") {
    if (!end) return begin && begin > today ? `Closed from ${dayText(begin, today)} until further notice` : "Closed until further notice";
    return begin ? `Closed for refurbishment ${dayRange(begin, end, today)}` : `Closed for refurbishment until ${dayText(end, today)}`;
  }
  if (begin && end) return `Runs ${dayRange(begin, end, today)}`;
  if (begin) return `Runs from ${dayText(begin, today)}`;
  return end ? `Runs until ${dayText(end, today)}` : "Dates not announced";
}

/** An item's dates that aren't over, soonest first. A retirement stays: it's still gone. */
export function currentEntries(dates: ItemDateEntry[] | null | undefined, today: string): ItemDateEntry[] {
  return usableEntries(dates)
    .filter((e) => e.status === "retired" || !e.end || e.end >= today)
    .sort((a, b) => (a.begin ?? a.end ?? "").localeCompare(b.begin ?? b.end ?? ""));
}

/** With no days to plan for: what applies now or comes next, or "" when there's nothing to say. */
export function whatsNext(dates: ItemDateEntry[] | null | undefined, today: string): string {
  const now = availabilityOn(dates, today, today);
  if (!now) return "";
  if (now.state !== "available" && now.reason !== "out-of-season") return availabilityLabel(now, today);
  const [next] = currentEntries(dates, today);
  return next ? entryText(next, today) : availabilityLabel(now, today).replace(" on this date", "");
}
