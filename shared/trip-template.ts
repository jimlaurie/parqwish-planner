// ==================== TRIP TEMPLATES ====================
// What a template carries from a trip, and how a template becomes a new
// trip. A template keeps the reusable parts of a trip (wishes, packing,
// where you stay and how you get around, notes) and drops what belongs to
// one particular trip (dates, confirmation numbers, progress, the day-by-day
// schedule, photos, trails, collaborators).
//
// Moved here from the Planner's src/lib on 23 Dec 2026, when Pal 2.0 got
// templates too (docs/pal-2.0-design.md §8.4).
// Pure helpers: no I/O. Copied into parqwish-planner/shared/: change both.

import type { Trip } from "./types/trip";
import type { SelectionOwner, TripWishSelection } from "./types/wish";
import type { TripPackingSelection } from "./types/packing";
import { isLocalOwner, DEFAULT_TRIP_USER_ID } from "./selection-owners";

type TripContent = Pick<Trip, "resortIds" | "flights" | "hotels" | "transports" | "notes">;

/** What copying a wish selection reads: the Planner's whole selections and Pal's shorter ones both fit. */
export type CopyableWishSelection = Pick<TripWishSelection, "wishId" | "userId" | "owners" | "maxWait" | "travelTime">;
export type CopyablePackingSelection = Pick<TripPackingSelection, "itemId" | "userId" | "owners">;

// ==================== CONTENT ====================

/** The reusable content of a trip: travel details without dates or confirmations, notes, resorts. */
export function templateContentFrom(trip: Partial<TripContent>): Partial<Trip> {
  const content: Partial<Trip> = {};
  if (trip.resortIds) content.resortIds = [...trip.resortIds];
  if (trip.flights?.length) {
    content.flights = trip.flights.map(({ airline, flightNumber, from, to, notes }) => ({ airline, flightNumber, from, to, notes }));
  }
  if (trip.hotels?.length) content.hotels = trip.hotels.map(({ name, notes }) => ({ name, notes }));
  if (trip.transports?.length) content.transports = trip.transports.map(({ type, details, notes }) => ({ type, details, notes }));
  if (trip.notes) content.notes = trip.notes;
  return content;
}

/**
 * A new trip or template record holding `content`, with nothing from any
 * other trip's identity. A template's hotels carry no dates, so on a new
 * trip they're booked for the trip's own dates.
 */
export function newTripRecord(
  base: { id: string; name: string; startDate: string; endDate: string; isTemplate: boolean; now: number },
  content: Partial<Trip>,
): Trip {
  const hotels = !base.isTemplate && content.hotels
    ? content.hotels.map((h) => ({ ...h, checkIn: h.checkIn || base.startDate, checkOut: h.checkOut || base.endDate }))
    : content.hotels;
  return {
    ...content,
    ...(hotels ? { hotels } : {}),
    id: base.id,
    name: base.name,
    startDate: base.isTemplate ? "" : base.startDate,
    endDate: base.isTemplate ? "" : base.endDate,
    isTemplate: base.isTemplate,
    phase: "plan",
    createdAt: base.now,
    updatedAt: base.now,
  };
}

// ==================== SELECTIONS ====================

/**
 * The people a copied selection belongs to: this account's Trip Users only
 * (a collaborator's wish on a shared trip isn't yours to reuse), each once,
 * with their account stamp cleared so the next push stamps it fresh. Falls
 * back to the primary user.
 */
export function copiedOwners(owners: SelectionOwner[] | undefined, userId: string | undefined, myUid?: string): SelectionOwner[] {
  const source = owners?.length ? owners : [{ userId: userId ?? DEFAULT_TRIP_USER_ID }];
  const local = [...new Set(source.filter((o) => isLocalOwner(o, myUid)).map((o) => o.userId))];
  return (local.length ? local : [DEFAULT_TRIP_USER_ID]).map((id) => ({ userId: id }));
}

/** Copies wish selections onto another trip, as fresh ideas (not done, not scheduled). */
export function copyWishSelections(sels: readonly CopyableWishSelection[], tripId: string, now: number, myUid?: string): TripWishSelection[] {
  return sels.map((s) => {
    const owners = copiedOwners(s.owners, s.userId, myUid);
    const copy: TripWishSelection = {
      id: `${tripId}__${s.wishId}`,
      tripId,
      wishId: s.wishId,
      completed: false,
      status: "idea",
      addedAt: now,
      updatedAt: now,
      userId: owners[0].userId,
      owners,
    };
    if (s.maxWait !== undefined) copy.maxWait = s.maxWait;
    if (s.travelTime !== undefined) copy.travelTime = s.travelTime;
    return copy;
  });
}

/** Copies packing selections onto another trip, all unpacked. */
export function copyPackingSelections(sels: readonly CopyablePackingSelection[], tripId: string, now: number, myUid?: string): TripPackingSelection[] {
  return sels.map((s) => {
    const owners = copiedOwners(s.owners, s.userId, myUid);
    return {
      id: `${tripId}__${s.itemId}`,
      tripId,
      itemId: s.itemId,
      completed: false,
      addedAt: now,
      updatedAt: now,
      userId: owners[0].userId,
      owners,
    };
  });
}

// ==================== NAMES AND SUMMARIES ====================

/** The default template's id, if one is starred. */
export function defaultTemplateId(templates: readonly Pick<Trip, "id" | "isDefaultTemplate">[]): string | null {
  return templates.find((t) => t.isDefaultTemplate)?.id ?? null;
}

/** A template's name from its trip's: "Fall Break" → "Fall Break (Template)". */
export function templateNameFor(tripName: string): string {
  return `${nameFromTemplate(tripName.trim())} (Template)`;
}

/** A trip's name from its template's: "Fall Break (Template)" → "Fall Break". */
export function nameFromTemplate(templateName: string): string {
  return templateName.replace(/\s*\(Template\)\s*$/, "").trim() || templateName;
}

/** What a template holds, for telling templates apart: "18 wishes · 14 packing · hotel". */
export function templateSummary(t: { wishes: number; packing: number; hotels?: unknown[]; flights?: unknown[]; notes?: string }): string {
  const parts: string[] = [];
  if (t.wishes) parts.push(`${t.wishes} wish${t.wishes === 1 ? "" : "es"}`);
  if (t.packing) parts.push(`${t.packing} packing`);
  if (t.hotels?.length) parts.push(t.hotels.length === 1 ? "hotel" : `${t.hotels.length} hotels`);
  if (t.flights?.length) parts.push(t.flights.length === 1 ? "flight" : `${t.flights.length} flights`);
  if (t.notes?.trim()) parts.push("notes");
  return parts.length ? parts.join(" · ") : "Empty";
}
