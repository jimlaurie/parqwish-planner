// The dates of a trip, for what's there on them (lib/item-availability.ts).

import { datesBetween } from "@/lib/dates";
import type { PlannedDays } from "@/lib/item-availability";

/** Every date of the trip, or null with no trip, or one without dates yet. */
export function tripDays(trip: { startDate: string; endDate: string } | null | undefined): PlannedDays {
  const days = trip ? datesBetween(trip.startDate, trip.endDate) : [];
  return days.length > 0 ? days : null;
}
