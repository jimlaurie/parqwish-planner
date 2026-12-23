// ==================== QUICK TRIP KINDS ====================
// A quick trip asks only for a name and a day (decided 22 Dec 2026;
// docs/pal-2.0-design.md §3): Pal's Dream › Quick trip, and the Planner's
// + New Trip menu. One list, so both apps offer the same five and say the
// same things; where each kind opens is each app's own screen.
//
// Pure helpers: no I/O. Copied into parqwish-planner/shared/: change both.

import { quickTripName } from "./new-trip";

export type QuickTripKind = "pop" | "collections" | "shopping" | "dining" | "event";

/** What opens once the trip is made; "none" leaves you where you were. */
export type QuickTripOpens = "none" | "collection" | "shopping" | "dining";

export interface QuickTripType {
  kind: QuickTripKind;
  label: string;
  detail: string;
  opens: QuickTripOpens;
}

export const QUICK_TRIPS: readonly QuickTripType[] = [
  { kind: "pop", label: "Pop In-n-Out", detail: "Just a name and a day", opens: "none" },
  { kind: "collections", label: "Collections", detail: "Pins, ears and other finds", opens: "collection" },
  { kind: "shopping", label: "Shopping", detail: "Things to take home", opens: "shopping" },
  { kind: "dining", label: "Dining", detail: "A day for a favorite meal", opens: "dining" },
  { kind: "event", label: "Special Event", detail: "A ticketed party or after-hours night", opens: "none" },
];

export function quickTripType(kind: QuickTripKind): QuickTripType {
  const type = QUICK_TRIPS.find((t) => t.kind === kind);
  if (!type) throw new Error(`Unknown quick trip: ${kind}`);
  return type;
}

// ==================== TICKETED EVENTS ====================

/** A day's ticketed event from its park hours. */
export interface TicketedEvent {
  listed: boolean;
  /** Null when there's none, or it's listed only as a "Special Ticketed Event" */
  name: string | null;
}

export const MAX_TRIP_NAME = 60;
const NOT_A_NAME = /^(special )?ticketed event$/i;

/** The first named event in a day's hours file (data/hours/<date>.json: each park's specialHours[].description). */
export function ticketedEvent(hours: object): TicketedEvent {
  const names = Object.values(hours).flatMap((park) => {
    const special = park && typeof park === "object" ? (park as { specialHours?: unknown }).specialHours : null;
    if (!Array.isArray(special)) return [];
    return special.map((s) => String((s as { description?: string } | null)?.description ?? "").trim()).filter(Boolean);
  });
  const named = names.find((n) => !NOT_A_NAME.test(n));
  return { listed: names.length > 0, name: named ? named.slice(0, MAX_TRIP_NAME).trim() : null };
}

/** The name a quick trip starts with, until the person types their own. */
export function quickTripStartName(kind: QuickTripKind, date: string, event: TicketedEvent | null): string {
  return (kind === "event" && event?.name) || quickTripName(date);
}

/** Under a Special Event's day: where its name came from, or why there isn't one. `event` is null when the hours weren't found. */
export function eventNote(event: TicketedEvent | null): string {
  if (!event) return "That day's park hours weren't found (they're posted about a month ahead). Type the event's name.";
  if (event.name) return "Named after that day's ticketed event.";
  return event.listed ? "That day has a ticketed event, but its name isn't listed. Type it above."
    : "No ticketed event is listed for that day. Type its name above.";
}
