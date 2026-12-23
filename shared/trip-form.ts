// ==================== TRIP FORM RULES ====================
// The rules both trip editors share: the Planner's Edit Trip page and Pal
// 2.0's Full Detail (docs/pal-2.0-design.md §3). Moved here from the
// Planner's trip-editor/ on 23 Dec 2026.
// Pure helpers: no I/O. Copied into parqwish-planner/shared/: change both.

import type { Trip } from "./types/trip";

export const TRANSPORT_TYPES = ["Rental Car", "Uber/Lyft", "Hotel Shuttle", "Personal Vehicle", "Public Transit", "Other"] as const;

/** Why the form can't be saved yet, or null when it can. */
export function tripSaveBlocker(form: Partial<Pick<Trip, "name" | "startDate" | "endDate" | "isTemplate">>): string | null {
  if (!form.name?.trim()) return "Give the trip a name.";
  if (form.isTemplate) return null;
  if (!form.startDate || !form.endDate) return "Set the start and end dates.";
  if (form.endDate < form.startDate) return "The end date is before the start date.";
  return null;
}

type DatesAndHotels = Partial<Pick<Trip, "startDate" | "endDate" | "hotels">>;

/**
 * Moving the trip's dates moves any hotel stay that was booked for exactly
 * the old start or end (a trip made from a template gets its hotel booked
 * for the trip's dates, first today, until the real dates are set).
 * Returns `prev.hotels` itself when nothing changes.
 */
export function hotelsFollowingDates(prev: DatesAndHotels, next: DatesAndHotels): Trip["hotels"] {
  const moved = (from?: string, to?: string) => !!from && from !== to;
  if (!prev.hotels?.length || (!moved(prev.startDate, next.startDate) && !moved(prev.endDate, next.endDate))) return prev.hotels;
  return prev.hotels.map((h) => ({
    ...h,
    checkIn: h.checkIn && h.checkIn === prev.startDate ? next.startDate : h.checkIn,
    checkOut: h.checkOut && h.checkOut === prev.endDate ? next.endDate : h.checkOut,
  }));
}

/** Drops flight, hotel, and transport entries that were added but never filled in. */
export function filledIn<T extends object>(items: T[] | undefined): T[] | undefined {
  return items?.filter((item) => Object.values(item).some((v) => typeof v === "string" && v.trim() !== ""));
}
