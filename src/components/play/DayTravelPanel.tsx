"use client";

// ==================== DAY TRAVEL PANEL ====================
// The day's travel on the Plan page: flights, the hotel's check-in or
// check-out and transport, from Edit Trip's travel details, so the first and
// last days show "Flight home 4:15 PM" beside the plans. Which entries and
// their order: @shared/trip-travel-days (shared with Pal). Hidden when the
// day has none; Edit opens Edit Trip and comes back here.

import Link from "next/link";
import { usePathname } from "next/navigation";
import { travelForDay, type TravelDayEntry } from "@shared/trip-travel-days";
import type { Trip } from "@/lib/db";
import { editTripHref } from "@/lib/return-path";
import { formatTime12 } from "@/lib/time-format";

const ACCENT = "var(--color-accent-preview)";

export default function DayTravelPanel({ trip, date }: { trip: Trip; date: string | null }) {
  const pathname = usePathname();
  const entries = travelForDay(trip, date ?? "");
  if (!date || entries.length === 0) return null;
  return (
    <section aria-label="Travel" data-testid="day-travel-panel" className="w-full max-w-3xl mb-4 rounded-xl p-3"
      style={{ backgroundColor: "var(--color-bg-card)", border: "1px solid var(--color-border-subtle)" }}>
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-sm font-bold" style={{ color: "var(--color-text-primary)" }}>Travel</h2>
        <Link href={editTripHref(trip.id, pathname)} className="text-xs font-semibold px-2 py-0.5 rounded-md"
          style={{ color: ACCENT, border: `1px solid color-mix(in srgb, ${ACCENT} 45%, transparent)` }}>
          Edit
        </Link>
      </div>
      <ul className="flex flex-col gap-2">
        {entries.map((entry, i) => <TravelRow key={`${entry.kind}-${i}`} entry={entry} />)}
      </ul>
    </section>
  );
}

function TravelRow({ entry }: { entry: TravelDayEntry }) {
  const time = formatTime12(entry.time);
  const extras = [entry.confirmation && `Confirmation ${entry.confirmation}`, entry.notes].filter(Boolean).join(" · ");
  return (
    <li data-testid="day-travel-entry" className="flex items-start gap-3 rounded-lg px-3 py-2"
      style={{ backgroundColor: "var(--color-surface-sunken)" }}>
      <span className="w-16 shrink-0 text-xs font-semibold leading-5 tabular-nums" style={{ color: ACCENT }}>{time}</span>
      <span aria-hidden className="text-base leading-5">{entry.icon}</span>
      <div className="min-w-0">
        <p className="text-sm font-semibold leading-5" style={{ color: "var(--color-text-primary)" }}>
          {entry.title}
          {entry.detail && <span className="font-normal" style={{ color: "var(--color-text-secondary)" }}> · {entry.detail}</span>}
        </p>
        {extras && <p className="text-xs mt-0.5" style={{ color: "var(--color-text-muted)" }}>{extras}</p>}
      </div>
    </li>
  );
}
