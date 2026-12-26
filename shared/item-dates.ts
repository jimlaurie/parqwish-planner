// ==================== ITEM DATES ====================
// When a ride, show, restaurant, shop or place is there: its seasons,
// refurbishments, retirement and opening, entered by hand in Admin and
// published on each item as `dates` (docs/seasonal-and-events-design.md §2).
// Pure rules, no I/O. Kept identical in both repos' shared/. The server's copy
// of availabilityOn is functions/itemDates.js (Pal's
// utils/__tests__/itemDatesParity.test.ts keeps the two the same): change one,
// change the other.

// ==================== TYPES ====================

export type ItemDateStatus = "seasonal" | "refurbishment" | "retired" | "opening-soon";

/** One dated entry. Days are the park's, "YYYY-MM-DD"; both ends count. */
export interface ItemDateEntry {
  status: ItemDateStatus;
  /** Seasonal: first day it runs. Refurbishment: first day closed. Opening soon: projected opening. */
  begin: string | null;
  /** Seasonal: last day it runs. Refurbishment: last day closed. Retired: last day of operation. */
  end: string | null;
  /** Shown to people, e.g. "Reopens with a new track". */
  note?: string;
  /** The named season the entry came from, on published items only. */
  season?: string;
}

export type AvailabilityReason =
  | "retired"
  | "opening-soon"
  | "refurbishment"
  | "out-of-season"
  | "dates-not-announced"
  | "expected"
  | "no-reopening-date";

export interface ItemAvailability {
  /** "dimmed": probably there, but its dates for that time aren't announced yet. */
  state: "available" | "dimmed" | "unavailable";
  reason: AvailabilityReason | null;
  /** The entry that decided it. */
  entry: ItemDateEntry | null;
}

// ==================== LIMITS ====================

/** With no reopening date, a refurbishment hides an item for this many days. */
export const OPEN_ENDED_DAYS = 90;
/** How far a season may move from one year to the next (Lunar New Year moves by about three weeks). */
export const SEASON_DRIFT_DAYS = 21;
/** Two seasonal entries that begin this close together are the same year's run. */
export const SAME_RUN_DAYS = 60;
/** How many years ahead an old run still suggests a season's dates. */
export const ESTIMATE_YEARS = 2;

const STATUSES: ItemDateStatus[] = ["seasonal", "refurbishment", "retired", "opening-soon"];

// ==================== DAYS ====================

interface Span { begin: number | null; end: number | null }

/** Whole days since 1970 for "YYYY-MM-DD" (`addYears` later), or null if it isn't a real date. */
export function dayNumber(iso: unknown, addYears = 0): number | null {
  const match = typeof iso === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return Date.UTC(year + addYears, month - 1, day) / 86_400_000;
}

function spanOf(entry: ItemDateEntry, addYears = 0): Span {
  return { begin: dayNumber(entry.begin, addYears), end: dayNumber(entry.end, addYears) };
}

function covers(span: Span, day: number, slack = 0): boolean {
  return (span.begin === null || day >= span.begin - slack) && (span.end === null || day <= span.end + slack);
}

/** Two runs that overlap, or begin close together, are the same year's. */
function isSameRun(a: Span, b: Span): boolean {
  const startsBeforeEnd = (x: Span, y: Span) => x.begin === null || y.end === null || x.begin <= y.end;
  if (startsBeforeEnd(a, b) && startsBeforeEnd(b, a)) return true;
  return a.begin !== null && b.begin !== null && Math.abs(a.begin - b.begin) <= SAME_RUN_DAYS;
}

/** The entries that can be used; anything malformed is left out. */
export function usableEntries(dates: unknown): ItemDateEntry[] {
  if (!Array.isArray(dates)) return [];
  const isDay = (value: unknown) => value === null || value === undefined || dayNumber(value) !== null;
  return dates.filter((e) => !!e && STATUSES.includes(e.status) && isDay(e.begin) && isDay(e.end));
}

// ==================== RULES ====================

const unavailable = (reason: AvailabilityReason, entry: ItemDateEntry): ItemAvailability => ({ state: "unavailable", reason, entry });

/** Retired, not open yet, or closed for refurbishment on that day. */
function closureOn(entries: ItemDateEntry[], day: number, today: number): ItemAvailability | null {
  const of = (status: ItemDateStatus) => entries.filter((e) => e.status === status);
  const retired = of("retired").find((e) => { const { end } = spanOf(e); return end === null || day > end; });
  if (retired) return unavailable("retired", retired);
  const opening = of("opening-soon").find((e) => { const { begin } = spanOf(e); return begin === null || day < begin; });
  if (opening) return unavailable("opening-soon", opening);
  const closed = of("refurbishment").find((e) => covers(spanOf(e), day) && !isPastOpenEnd(e, day, today));
  return closed ? unavailable("refurbishment", closed) : null;
}

/** A refurbishment with no end, more than 90 days after today (or after it begins, if that's later). */
function isPastOpenEnd(entry: ItemDateEntry, day: number, today: number): boolean {
  const { begin, end } = spanOf(entry);
  return end === null && covers({ begin, end }, day) && day > Math.max(today, begin ?? today) + OPEN_ENDED_DAYS;
}

/** The old run that suggests the season will be on that day, if its dates for then aren't in yet. */
function estimatedRun(seasons: ItemDateEntry[], day: number): ItemDateEntry | null {
  for (let years = 1; years <= ESTIMATE_YEARS; years++) {
    const run = seasons.find((e) => {
      const moved = spanOf(e, years);
      if (moved.begin === null || moved.end === null || !covers(moved, day, SEASON_DRIFT_DAYS)) return false;
      return !seasons.some((other) => (other.begin || other.end) && isSameRun(spanOf(other), moved));
    });
    if (run) return run;
  }
  return null;
}

/** The season to name when it's out: the next one, or else the last. */
function nearestRun(seasons: ItemDateEntry[], day: number): ItemDateEntry {
  const begins = (e: ItemDateEntry) => spanOf(e).begin ?? -Infinity;
  const sorted = [...seasons].sort((a, b) => begins(a) - begins(b));
  return sorted.find((e) => begins(e) > day) ?? sorted[sorted.length - 1];
}

/** Outside its season on that day, or null when it's in season or has none. */
function seasonOn(entries: ItemDateEntry[], day: number): ItemAvailability | null {
  const seasons = entries.filter((e) => e.status === "seasonal");
  const dated = seasons.filter((e) => e.begin || e.end);
  if (seasons.length === 0 || dated.some((e) => covers(spanOf(e), day))) return null;
  const guess = seasons.find((e) => !e.begin && !e.end) ?? estimatedRun(dated, day);
  if (guess) return { state: "dimmed", reason: "dates-not-announced", entry: guess };
  return unavailable("out-of-season", nearestRun(dated, day));
}

/**
 * Whether an item is there on `date`, as known on `today`. Anything that
 * closes it wins over anything that only labels it. Null when it has no usable
 * dates (or a day isn't valid): go by the item's `status`, as before. For
 * today, live data that says it's running wins over this; the caller checks.
 */
export function availabilityOn(dates: ItemDateEntry[] | null | undefined, date: string, today: string): ItemAvailability | null {
  const entries = usableEntries(dates);
  const day = dayNumber(date);
  const now = dayNumber(today);
  if (entries.length === 0 || day === null || now === null) return null;
  const hidden = closureOn(entries, day, now) ?? seasonOn(entries, day);
  if (hidden) return hidden;
  const label = (reason: AvailabilityReason, entry: ItemDateEntry): ItemAvailability => ({ state: "available", reason, entry });
  const noReopening = entries.find((e) => e.status === "refurbishment" && isPastOpenEnd(e, day, now));
  if (noReopening) return label("no-reopening-date", noReopening);
  const expected = entries.find((e) => e.status === "opening-soon");
  return expected ? label("expected", expected) : { state: "available", reason: null, entry: null };
}

// ==================== WORDING ====================

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Feb 2", or "Feb 2, 2028" in another year than today's. */
export function dayText(iso: string, today: string): string {
  const [year, month, day] = iso.split("-");
  return `${MONTHS[Number(month) - 1]} ${Number(day)}${year === today.slice(0, 4) ? "" : `, ${year}`}`;
}

/** "Feb 2", "Feb 2–5" or "Feb 26–Mar 3", with the year said once when it isn't today's. */
export function dayRange(first: string, last: string, today: string): string {
  if (first === last) return dayText(first, today);
  const sameYear = first.slice(0, 4) === last.slice(0, 4);
  const begin = dayText(first, sameYear ? first : today);
  const end = dayText(last, today);
  return `${begin}–${first.slice(0, 7) === last.slice(0, 7) ? end.slice(4) : end}`;
}

function refurbishmentText({ begin, end }: ItemDateEntry, today: string): string {
  if (!end) return "Closed until further notice";
  if (!begin) return `Closed for refurbishment until ${dayText(end, today)}`;
  return `Closed for refurbishment ${dayRange(begin, end, today)}`;
}

/** What to say about an item on the day `availability` was worked out for; "" when there's nothing to say. */
export function availabilityLabel(availability: ItemAvailability | null, today: string): string {
  const entry = availability?.entry;
  if (!availability || !entry) return "";
  switch (availability.reason) {
    case "retired": return entry.end ? `Closed for good after ${dayText(entry.end, today)}` : "Closed for good";
    case "opening-soon":
    case "expected": return entry.begin ? `Expected to open ${dayText(entry.begin, today)}` : "Opening date not announced";
    case "refurbishment": return refurbishmentText(entry, today);
    case "no-reopening-date": return "Closed, no reopening date yet";
    case "out-of-season": return "Out of season on this date";
    case "dates-not-announced": return "Dates not announced";
    default: return "";
  }
}
