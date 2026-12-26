"use client";

// ==================== CATALOG STATUS FILTER ====================
// Ticked chips for each status in a park catalog tab (Open, Seasonal,
// Closed, with counts); untick one to hide those items for a shorter list.
// One remembered choice shared by every tab of both park catalog lists:
// Plan's "Add from the Park Catalog" (CatalogBrowser) and Preview's Add to
// Day › Park catalog (play/CatalogPicker). A show's status comes from the
// morning showtime sync, where "closed" means not on that day's schedule,
// so the Shows tab says so.
//
// "Not available" is the other way round: items that aren't there on any of
// the days being planned (their dates from Admin, lib/item-availability.ts)
// are hidden until it's ticked, and then shown faded with the reason.

import { useCallback, useMemo } from "react";
import type { ParkDataItem } from "@/lib/park-data";
import { useAppStore } from "@/lib/store";
import { useShowSchedules } from "@/hooks/use-show-schedules";
import type { ListItem } from "@/hooks/use-item-availability";

const STATUS_ORDER = ["operating", "seasonal", "closed"];
const STATUS_LABELS: Record<string, string> = { operating: "Open", seasonal: "Seasonal", closed: "Closed" };

/** Whether an item is still shown with the chips as they are. */
export function useCatalogStatusFilter(listing: ListItem): (item: ParkDataItem) => boolean {
  const hidden = useAppStore((s) => s.hiddenCatalogStatuses);
  const showNotAvailable = useAppStore((s) => s.showNotAvailable);
  return useCallback((item: ParkDataItem) => {
    const { status, notAvailable } = listing(item);
    return notAvailable ? showNotAvailable : !hidden.includes(status);
  }, [hidden, showNotAvailable, listing]);
}

/** "Nothing available matches", with where to find the ones that aren't: for an empty list. */
export function notAvailableHint(count: number): string {
  return `${count === 1 ? "1 match isn't" : `${count} matches aren't`} available on these dates. Tick "Not available" to see ${count === 1 ? "it" : "them"}.`;
}

function StatusChip({ label, count, on, accent, onToggle }: { label: string; count: number; on: boolean; accent: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={on}
      className="px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer transition-all duration-100"
      style={{
        backgroundColor: on ? `color-mix(in srgb, ${accent} 15%, transparent)` : "transparent",
        color: on ? accent : "var(--color-text-dim)",
        border: on ? `1px solid color-mix(in srgb, ${accent} 45%, transparent)` : "1px dashed var(--color-border-subtle)",
      }}
    >
      {on ? "✓ " : ""}{label} ({count})
    </button>
  );
}

interface CatalogStatusFilterProps {
  /** The tab's items, before the status filter (for the counts). */
  items: ParkDataItem[];
  /** How each is listed for the days being planned */
  listing: ListItem;
  accent: string;
  /** Called after a chip is toggled (e.g. to clear a selection that may now be hidden). */
  onChange?: () => void;
}

export default function CatalogStatusFilter({ items, listing, accent, onChange }: CatalogStatusFilterProps) {
  const hidden = useAppStore((s) => s.hiddenCatalogStatuses);
  const setHidden = useAppStore((s) => s.setHiddenCatalogStatuses);
  const showNotAvailable = useAppStore((s) => s.showNotAvailable);
  const setShowNotAvailable = useAppStore((s) => s.setShowNotAvailable);
  const { syncedOn } = useShowSchedules();

  const { counts, notAvailable } = useMemo(() => {
    const map = new Map<string, number>();
    let away = 0;
    for (const item of items) {
      const { status, notAvailable: isAway } = listing(item);
      if (isAway) away += 1;
      else map.set(status, (map.get(status) ?? 0) + 1);
    }
    const rank = (s: string) => (STATUS_ORDER.includes(s) ? STATUS_ORDER.indexOf(s) : STATUS_ORDER.length);
    return { counts: [...map].sort(([a], [b]) => rank(a) - rank(b)), notAvailable: away };
  }, [items, listing]);

  // Nothing to choose between: every item has the same status
  if (counts.length < 2 && notAvailable === 0) return null;

  const toggle = (status: string) => {
    setHidden(hidden.includes(status) ? hidden.filter((s) => s !== status) : [...hidden, status]);
    onChange?.();
  };
  const showsTab = items.some((i) => i.type === "show");
  const asOf = showsTab && syncedOn
    ? new Date(`${syncedOn}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })
    : null;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by status">
        {counts.map(([status, n]) => (
          <StatusChip key={status} label={STATUS_LABELS[status] ?? status.charAt(0).toUpperCase() + status.slice(1)}
            count={n} on={!hidden.includes(status)} accent={accent} onToggle={() => toggle(status)} />
        ))}
        {notAvailable > 0 && (
          <StatusChip label="Not available" count={notAvailable} on={showNotAvailable} accent={accent}
            onToggle={() => { setShowNotAvailable(!showNotAvailable); onChange?.(); }} />
        )}
      </div>
      {asOf && (
        <p className="text-[10px] mt-1" style={{ color: "var(--color-text-dim)" }}>
          Show status as of {asOf}: closed means not on that day&rsquo;s schedule.
        </p>
      )}
    </div>
  );
}
