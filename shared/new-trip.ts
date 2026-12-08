// ==================== NEW TRIP ====================
// A blank trip as both apps make it: the Planner's Quick Trip and + New Trip,
// and Pal's Start a trip on Home (docs/start-trip-in-pal-design.md, decided
// 8 Dec 2026). One record shape and one default name, so a trip started in
// Pal looks the same in the Planner as one made there.
//
// Pure helpers: no I/O. Copied into parqwish-planner/shared/: change both.

import type { Trip } from "./types/trip";

/** A trip as the overlap check needs it (the Planner's Trip and Pal's MobileTrip both fit). */
export interface TripSpan {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  isTemplate?: boolean;
  isArchived?: boolean;
}

/** "trip_1796591238733_vb69": the id both apps give a new trip. */
export function newTripId(now: number, random: () => number = Math.random): string {
  return `trip_${now}_${random().toString(36).slice(2, 6)}`;
}

/** "New Trip – Oct 13" for a YYYY-MM-DD date (as written: no time zone can move it). */
export function quickTripName(date: string): string {
  const label = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return `New Trip – ${label}`;
}

/**
 * A new, empty trip. resortIds is left out for Disneyland Resort alone, as the
 * Planner does (a missing list means ["disneyland_resort"]).
 */
export function blankTripRecord(base: {
  id: string; name: string; startDate: string; endDate: string; now: number; resortIds?: string[];
}): Trip {
  const onlyDisneyland = !base.resortIds?.length
    || (base.resortIds.length === 1 && base.resortIds[0] === "disneyland_resort");
  return {
    id: base.id,
    name: base.name.trim(),
    startDate: base.startDate,
    endDate: base.endDate,
    isTemplate: false,
    ...(onlyDisneyland ? {} : { resortIds: base.resortIds }),
    phase: "plan",
    createdAt: base.now,
    updatedAt: base.now,
  };
}

/** The first live trip sharing a date with start…end (templates and archived trips don't count), else null. */
export function overlappingTrip<T extends TripSpan>(trips: readonly T[], startDate: string, endDate: string): T | null {
  return trips.find(t => !t.isTemplate && !t.isArchived && !!t.startDate && !!t.endDate
    && t.startDate <= endDate && startDate <= t.endDate) ?? null;
}

/** Why a new trip's name and dates can't be used, or null when they can. */
export function newTripProblem(name: string, startDate: string, endDate: string): string | null {
  if (!name.trim()) return "Give the trip a name.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return "Pick the trip's dates.";
  if (endDate < startDate) return "The trip can't end before it starts.";
  return null;
}
