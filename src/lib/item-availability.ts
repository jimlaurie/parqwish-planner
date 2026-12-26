// ==================== ITEM AVAILABILITY ====================
// How a park item is listed for the days being planned: hidden, dimmed or
// labelled by its dates from Admin (shared/item-dates.ts; dland-wishes
// docs/seasonal-and-events-design.md §2). An item without dates goes by its
// `status`, as before. Pure; checked in tests/e2e/item-dates.spec.ts.

import type { ParkDataItem } from "@/lib/park-data";
import { currentEntries, entryText, availabilityOver, whatsNext } from "@shared/item-dates-trip";

/** The trip's days or the one day being planned; null when there are none to go by (no trip, or no trip dates). */
export type PlannedDays = string[] | null;

export interface ItemListing {
  /** For the status chips: "operating", "seasonal", "closed", "refurbishment"… */
  status: string;
  /** On none of the days: hidden unless "Not available" is ticked */
  notAvailable: boolean;
  /** Shown faded: not available, or its dates aren't announced */
  dimmed: boolean;
  /** What to say ("Closed Feb 2–5 of your trip"); "" for nothing */
  label: string;
  /** Whether the label is a warning rather than something worth knowing */
  warn: boolean;
}

export interface Now {
  /** Today at the park */
  today: string;
  /** The park day the latest showtimes are for, or null */
  showtimesOn: string | null;
}

const SOME_DAYS = "Runs on some days";

/** A show with times on today's schedule is running today, whatever its dates say. */
function runsToday(item: ParkDataItem, now: Now): boolean {
  return item.type === "show" && now.showtimesOn === now.today && !!item.times?.length;
}

/** Listed by `status` alone: "Some days" items count as open, and say so. */
function byStatus(item: ParkDataItem): ItemListing {
  const someDays = !!item.someDays && (!item.status || item.status === "seasonal" || item.status === "operating");
  const status = someDays ? "operating" : item.status || "operating";
  return { status, notAvailable: false, dimmed: false, label: someDays ? SOME_DAYS : "", warn: false };
}

/** An item that's there on its dates: `status` is only about today, and "seasonal" is what the dates replace. */
function statusWhenThere(item: ParkDataItem, days: string[], today: string): string {
  const status = byStatus(item).status;
  const onlyToday = days.every((d) => d === today);
  return status === "seasonal" || !onlyToday ? "operating" : status;
}

export function listItem(item: ParkDataItem, days: PlannedDays, now: Now): ItemListing {
  const plain = byStatus(item);
  const join = (labels: string[]) => [...labels, plain.label].filter(Boolean).join(" · ");
  if (!days) {
    const next = whatsNext(item.dates, now.today);
    return { ...plain, label: join([next]), warn: !!next && plain.status !== "operating" };
  }
  const ahead = days.filter((d) => d >= now.today);
  const there = availabilityOver(item.dates, ahead, now.today, runsToday(item, now));
  if (!there) return plain;
  const notAvailable = there.state === "unavailable";
  return {
    status: there.state === "available" ? statusWhenThere(item, ahead, now.today) : "seasonal",
    notAvailable,
    dimmed: there.state !== "available",
    label: notAvailable ? there.labels.join(" · ") : join(there.labels),
    warn: there.warn,
  };
}

/** An item's dates that aren't over, in words with their notes, for its details. */
export function datesInWords(item: ParkDataItem, today: string): string[] {
  return currentEntries(item.dates, today).map((e) => [e.season, entryText(e, today), e.note].filter(Boolean).join(": "));
}
