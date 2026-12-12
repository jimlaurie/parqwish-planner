// ==================== TRIP TRAVEL DAYS ====================
// A trip's travel on one of its days: the flights dated that day, the hotel's
// check-in and check-out, and transport dated that day, all from Edit Trip's
// travel details (Trip.flights, hotels, transports). The Planner shows them on
// the day in Plan (DayTravelPanel); Pal can use the same list later. Pure.
// docs/marketing-media-plan.md › S5. Mirror any change into parqwish-planner.

import type { FlightLeg, HotelStay, TransportLeg } from "./types/trip";

export type TravelDayKind = "check-out" | "flight" | "transport" | "check-in";

export interface TravelDayEntry {
  kind: TravelDayKind;
  icon: string;
  /** 24-hour "HH:MM" when the entry has one (a flight's departure). */
  time?: string;
  /** "Flight Alaska 123", "Check in", "Rental Car" */
  title: string;
  /** "SNA → SEA", the hotel's name, a car's details */
  detail?: string;
  confirmation?: string;
  notes?: string;
}

export interface TripTravel {
  flights?: FlightLeg[];
  hotels?: HotelStay[];
  transports?: TransportLeg[];
}

const HHMM = /^\d{1,2}:\d{2}$/;

/** Trims a value; undefined when nothing is left. */
function clean(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text ? text : undefined;
}

function flightEntry(f: FlightLeg): TravelDayEntry {
  const name = [clean(f.airline), clean(f.flightNumber)].filter(Boolean).join(" ");
  const from = clean(f.from);
  const to = clean(f.to);
  const route = from && to ? `${from} → ${to}` : from ? `From ${from}` : to ? `To ${to}` : undefined;
  const time = clean(f.time);
  return {
    kind: "flight", icon: "✈️", time: time && HHMM.test(time) ? time : undefined,
    title: name ? `Flight ${name}` : "Flight", detail: route,
    confirmation: clean(f.confirmation), notes: clean(f.notes),
  };
}

function hotelEntry(h: HotelStay, kind: "check-in" | "check-out"): TravelDayEntry {
  return {
    kind, icon: "🏨", title: kind === "check-in" ? "Check in" : "Check out",
    detail: clean(h.name), confirmation: clean(h.confirmation), notes: clean(h.notes),
  };
}

function transportEntry(t: TransportLeg): TravelDayEntry {
  return { kind: "transport", icon: "🚗", title: clean(t.type) ?? "Transport", detail: clean(t.details), notes: clean(t.notes) };
}

/** Timed flights in time order, untimed ones after them in the order they were entered. */
function byFlightTime(a: TravelDayEntry, b: TravelDayEntry): number {
  if (a.time && b.time) return a.time.padStart(5, "0").localeCompare(b.time.padStart(5, "0"));
  return a.time ? -1 : b.time ? 1 : 0;
}

/**
 * The trip's travel on `date` (YYYY-MM-DD), in the day's order. Leaving: check
 * out, the car, then the flight. Arriving (or any other day): the flight, the
 * car, then check in. Empty when the day has no travel.
 */
export function travelForDay(trip: TripTravel, date: string): TravelDayEntry[] {
  if (!date) return [];
  const hotels = trip.hotels ?? [];
  const checkOuts = hotels.filter((h) => h.checkOut === date).map((h) => hotelEntry(h, "check-out"));
  const checkIns = hotels.filter((h) => h.checkIn === date).map((h) => hotelEntry(h, "check-in"));
  const flights = (trip.flights ?? []).filter((f) => f.date === date).map(flightEntry).sort(byFlightTime);
  const transports = (trip.transports ?? []).filter((t) => t.date === date).map(transportEntry);
  return checkOuts.length
    ? [...checkOuts, ...transports, ...flights, ...checkIns]
    : [...flights, ...transports, ...checkIns];
}
