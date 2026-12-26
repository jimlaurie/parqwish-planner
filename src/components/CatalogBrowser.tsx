"use client";

import { useEffect, useMemo, useState } from "react";
import { useParkData } from "@/hooks/use-park-data";
import { useTripWishes } from "@/hooks/use-trip-wishes";
import { useTrips } from "@/hooks/use-trips";
import { useUsers } from "@/hooks/use-users";
import { useAppStore } from "@/lib/store";
import { auth } from "@/lib/auth";
import { resolveOwnerBadge } from "@/lib/owner-badge";
import { hasOwner, isSameOwner } from "@shared/selection-owners";
import { PARK_DATA_TYPE_TO_TAG } from "@/lib/park-data";
import { catalogResorts, getResortRideStats, paidQueueLabel, resortParkNames } from "@/lib/resort-park-data";
import { DEFAULT_RESORT_ID, getResort, type ResortConfig } from "@shared/constants/resorts";
import { resortsForTrip, tripResortIds } from "@/lib/trip-resorts";
import type { ParkDataItem } from "@/lib/park-data";
import ScheduleTipModal from "@/components/ScheduleTipModal";
import CatalogNewPlace from "@/components/CatalogNewPlace";
import type { PickedPoint } from "@/components/play/PlacePickerMap";
import CatalogStatusFilter, { notAvailableHint, useCatalogStatusFilter } from "@/components/CatalogStatusFilter";
import { useItemListing } from "@/hooks/use-item-availability";
import { datesInWords, type ItemListing } from "@/lib/item-availability";
import { parkToday } from "@/lib/dates";
import { tripDays } from "@/lib/trip-days";
import { waitColor } from "@/components/publish/waitTimeColors";
import DataSourceNote from "@/components/DataSourceNote";

const SCHEDULE_TIP_SEEN_KEY = "parqwish_seen_schedule_tip";
/** The resort last browsed (the switcher shows only when RESORTS_AVAILABLE). */
const CATALOG_RESORT_KEY = "parqwish_catalog_resort";

const ACCENT = "var(--color-accent-plan)";

// ==================== TYPES ====================

type TabType = ParkDataItem["type"];

interface Tab {
  id: TabType;
  label: string;
  icon: string;
}

/** The tab for each of Pick's type filters; "other" has none. */
const TAB_FOR_TAG: Record<string, TabType> = { rides: "ride", shows: "show", eats: "dining", shopping: "shop", place: "place" };

const TABS: Tab[] = [
  { id: "ride",   label: "Rides",  icon: "🎢" },
  { id: "show",   label: "Shows",  icon: "🎭" },
  { id: "dining", label: "Dining", icon: "🍽️" },
  { id: "shop",   label: "Shops",  icon: "🛍️" },
  { id: "place",  label: "Places", icon: "📍" },
];

// Matches PARK_LABELS values (web/src/lib/park-data.ts) — the exact strings
// item.park holds. Unmatched park names sort last rather than being dropped.
const PARK_DISPLAY_ORDER = ["Disneyland", "California Adventure", "Downtown Disney", "Hotels", "Disneyland Resort"];

// ==================== ROW FACTS ====================
// The at-a-glance details under each catalog row — what someone would
// otherwise look up elsewhere before deciding whether to add it.

/** Historical wait/reliability for one ride, from the nightly BigQuery stats. */
interface RideInsight {
  weekdayWait?: number;
  weekendWait?: number;
  breakdownPct?: number;
}

/** A ride down on at least this share of its open days gets an "Often down"
 *  flag. Breakdowns of 10+ minutes are common (the median ride has one on
 *  ~40% of days), so only the genuinely unreliable end is worth calling out. */
const OFTEN_DOWN_PCT = 70;

type ChipTone = "neutral" | "info" | "warning";

interface RowChip {
  key: string;
  label: string;
  tone?: ChipTone;
  title?: string;
  dotColor?: string;
}

function typicalWait(insight?: RideInsight): number | undefined {
  const waits = [insight?.weekdayWait, insight?.weekendWait].filter((w): w is number => w != null);
  if (waits.length === 0) return undefined;
  // Nearest 5 minutes: a 90-day median doesn't justify "~23 min". The chip's
  // tooltip keeps the exact weekday/weekend medians.
  const avg = waits.reduce((a, b) => a + b, 0) / waits.length;
  return Math.max(5, Math.round(avg / 5) * 5);
}

function heightInches(item: ParkDataItem): number | undefined {
  // 0 in either field means "no minimum height", not "0 inches".
  if (item.heightCm != null && item.heightCm > 0) return Math.round(item.heightCm / 2.54);
  const parsed = item.heightRequirement != null ? parseInt(String(item.heightRequirement), 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function rideChips(item: ParkDataItem, insight: RideInsight | undefined, paidQueue: string): RowChip[] {
  const chips: RowChip[] = [];
  const wait = typicalWait(insight);
  if (wait != null) {
    chips.push({
      key: "wait",
      label: wait <= 5 ? "Usually a short wait" : `~${wait} min typical`,
      dotColor: waitColor(wait),
      title: `Median standby wait over the last 90 days — weekdays ${insight?.weekdayWait ?? "–"} min, weekends ${insight?.weekendWait ?? "–"} min`,
    });
  }
  const inches = heightInches(item);
  if (inches != null) chips.push({ key: "height", label: `${inches}\u2033+`, title: `Minimum height ${inches} inches` });
  if (item.hasLL) chips.push({ key: "ll", label: `\u26A1 ${paidQueue}`, tone: "info" });
  if (insight?.breakdownPct != null && insight.breakdownPct >= OFTEN_DOWN_PCT) {
    chips.push({
      key: "down",
      label: "Often down",
      tone: "warning",
      title: `Had a breakdown of 10+ minutes on ${Math.round(insight.breakdownPct)}% of the days it was open (last 90 days)`,
    });
  }
  return chips;
}

/** Park data mixes "fireworks" and "Gift Shop" — normalize the first letter. */
function capFirst(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function otherChips(item: ParkDataItem): RowChip[] {
  const chips: RowChip[] = [];
  if (item.type === "show") {
    if (item.showTypes?.length) chips.push({ key: "stype", label: capFirst(item.showTypes[0]) });
    if (item.duration != null) chips.push({ key: "dur", label: `${item.duration} min` });
  } else if (item.type === "dining") {
    if (item.diningType) chips.push({ key: "dtype", label: capFirst(item.diningType) });
    if (item.requiresReservations ?? item.reservations) chips.push({ key: "res", label: "Reservations", tone: "info" });
  } else if (item.type === "shop") {
    if (item.shopType) chips.push({ key: "shtype", label: capFirst(item.shopType) });
  } else if (item.type === "place" && item.category) {
    chips.push({ key: "cat", label: capFirst(item.category) });
  }
  return chips;
}

// Theme-aware accents rather than --color-info/--color-warning: those two are
// fixed hexes (a dark blue that's hard to read on the night theme, and the
// same gold as the Plan accent), while these adjust for day/night.
const CHIP_TONES: Record<ChipTone, { bg: string; fg: string }> = {
  neutral: { bg: "var(--color-surface-raised)", fg: "var(--color-text-secondary)" },
  info: { bg: "color-mix(in srgb, var(--color-accent-publish) 16%, transparent)", fg: "var(--color-accent-publish)" },
  warning: { bg: "color-mix(in srgb, var(--color-accent-preview) 16%, transparent)", fg: "var(--color-accent-preview)" },
};

function RowChips({ chips }: { chips: RowChip[] }) {
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1 mt-1">
      {chips.map((c) => {
        const tone = CHIP_TONES[c.tone ?? "neutral"];
        return (
          <span
            key={c.key}
            title={c.title}
            className="inline-flex items-center gap-1 text-[10px] leading-none px-1.5 py-1 rounded"
            style={{ backgroundColor: tone.bg, color: tone.fg }}
          >
            {c.dotColor && (
              <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: c.dotColor }} />
            )}
            {c.label}
          </span>
        );
      })}
    </div>
  );
}

// ==================== DETAIL PANEL ====================

function StatusBadge({ status }: { status?: string }) {
  if (!status) return null;
  const isOpen = status === "operating";
  return (
    <span
      className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full capitalize"
      style={{
        backgroundColor: isOpen
          ? "color-mix(in srgb, var(--color-success) 15%, transparent)"
          : "color-mix(in srgb, var(--color-error) 15%, transparent)",
        color: isOpen ? "var(--color-success)" : "var(--color-error)",
      }}
    >
      {status === "operating" ? "Open" : status}
    </span>
  );
}

function DetailChips({ items, color }: { items: string[]; color?: string }) {
  return (
    <div className="flex flex-wrap gap-1 mt-1">
      {items.map((item) => (
        <span
          key={item}
          className="text-[10px] px-2 py-0.5 rounded-full capitalize"
          style={{
            backgroundColor: "var(--color-surface-raised)",
            color: color ?? "var(--color-text-muted)",
          }}
        >
          {item}
        </span>
      ))}
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex gap-2 text-xs">
      <span style={{ color: "var(--color-text-dim)", minWidth: 80 }}>{label}</span>
      <span style={{ color: "var(--color-text-primary)" }}>{value}</span>
    </div>
  );
}

function formatTime(t: string): string {
  const [h, m] = t.split(":").map(Number);
  const period = h >= 12 ? "PM" : "AM";
  const hour = h > 12 ? h - 12 : h === 0 ? 12 : h;
  return `${hour}:${String(m).padStart(2, "0")} ${period}`;
}

function ItemDetail({ item, listing, paidQueue }: {
  item: ParkDataItem;
  listing: ItemListing;
  /** What the resort's paid line is called ("Lightning Lane", "Fast Lane") */
  paidQueue: string;
}) {
  const rows: React.ReactNode[] = [];

  // Not on the days being planned: the row's label says why
  if (item.status && !listing.dimmed) {
    rows.push(<DetailRow key="status" label="Status" value={<StatusBadge status={listing.status} />} />);
  }
  const dates = datesInWords(item, parkToday());
  if (dates.length > 0) {
    rows.push(<DetailRow key="dates" label="Dates" value={<>{dates.map((d) => <span key={d} className="block">{d}</span>)}</>} />);
  }

  if (item.type === "ride") {
    if (item.rideType) rows.push(<DetailRow key="rideType" label="Type" value={item.rideType} />);
    if (item.heightCm != null) {
      const inches = Math.round(item.heightCm / 2.54);
      rows.push(<DetailRow key="height" label="Height" value={`${item.heightCm} cm (${inches}")`} />);
    } else if (item.heightRequirement) {
      rows.push(<DetailRow key="heightReq" label="Height" value={item.heightRequirement} />);
    }
    if (item.hasLL != null) {
      rows.push(<DetailRow key="ll" label={paidQueue} value={item.hasLL ? "Yes" : "No"} />);
    }
    if (item.warnings?.length) {
      rows.push(
        <div key="warn" className="flex gap-2 text-xs">
          <span style={{ color: "var(--color-text-dim)", minWidth: 80 }}>Warnings</span>
          <DetailChips items={item.warnings} />
        </div>
      );
    }
    if (item.closureReason) {
      rows.push(<DetailRow key="close" label="Note" value={item.closureReason} />);
    }
  }

  if (item.type === "show") {
    if (item.showTypes?.length) {
      rows.push(
        <div key="showType" className="flex gap-2 text-xs items-start">
          <span style={{ color: "var(--color-text-dim)", minWidth: 80 }}>Type</span>
          <DetailChips items={item.showTypes} />
        </div>
      );
    }
    if (item.duration != null) {
      rows.push(<DetailRow key="dur" label="Duration" value={`${item.duration} min`} />);
    }
    if (item.timeRanges?.length) {
      const rangeStr = item.timeRanges
        .map((r) => `${formatTime(r.start)} – ${formatTime(r.end)}`)
        .join(", ");
      rows.push(<DetailRow key="hours" label="Hours" value={rangeStr} />);
    } else if (item.times?.length) {
      rows.push(<DetailRow key="times" label="Times" value={item.times.map(formatTime).join(", ")} />);
    }
  }

  if (item.type === "dining") {
    if (item.diningType) rows.push(<DetailRow key="dType" label="Service" value={item.diningType} />);
    if (item.cuisine) rows.push(<DetailRow key="cuisine" label="Cuisine" value={item.cuisine} />);
    const needsRes = item.requiresReservations ?? (item.reservations === true);
    rows.push(<DetailRow key="res" label="Reservations" value={needsRes ? "Required" : "Not required"} />);
    if (item.url || item.menuUrl || item.reservationUrl) {
      rows.push(
        <div key="links" className="flex flex-wrap gap-2 pt-0.5">
          {item.url && (
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[11px] font-semibold px-2.5 py-1 rounded-full transition-opacity hover:opacity-80"
              style={{ backgroundColor: "var(--color-surface-raised)", color: ACCENT }}
              onClick={(e) => e.stopPropagation()}
              title="Opens Disney's site in a new tab"
            >
              {"\u{1F517}"} View {"\u2197"}
            </a>
          )}
          {item.menuUrl && (
            <a
              href={item.menuUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[11px] font-semibold px-2.5 py-1 rounded-full transition-opacity hover:opacity-80"
              style={{ backgroundColor: "var(--color-surface-raised)", color: ACCENT }}
              onClick={(e) => e.stopPropagation()}
              title="Opens Disney's site in a new tab"
            >
              {"\u{1F37D}\uFE0F"} Menu {"\u2197"}
            </a>
          )}
          {item.reservationUrl && (
            <a
              href={item.reservationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[11px] font-semibold px-2.5 py-1 rounded-full transition-opacity hover:opacity-80"
              style={{ backgroundColor: "var(--color-surface-raised)", color: ACCENT }}
              onClick={(e) => e.stopPropagation()}
              title="Opens Disney's site in a new tab"
            >
              {"\u{1F4C5}"} Reserve {"\u2197"}
            </a>
          )}
        </div>
      );
    }
  }

  if (item.type === "shop") {
    if (item.shopType) rows.push(<DetailRow key="shopType" label="Type" value={item.shopType} />);
    if (item.hours) rows.push(<DetailRow key="hours" label="Hours" value={item.hours} />);
    if (item.acceptsAPDiscount != null) {
      rows.push(<DetailRow key="ap" label="AP Discount" value={item.acceptsAPDiscount ? "Yes" : "No"} />);
    }
    if (item.description) {
      rows.push(
        <div key="desc" className="text-xs" style={{ color: "var(--color-text-secondary)" }}>
          {item.description}
        </div>
      );
    }
    if (item.merchandiseCategories?.length) {
      rows.push(
        <div key="merch" className="flex gap-2 text-xs items-start">
          <span style={{ color: "var(--color-text-dim)", minWidth: 80 }}>Sells</span>
          <DetailChips items={item.merchandiseCategories} />
        </div>
      );
    }
    if (item.notableItems) {
      rows.push(
        <div key="notable" className="text-xs" style={{ color: "var(--color-text-muted)" }}>
          <span style={{ color: "var(--color-text-dim)" }}>Notable: </span>
          {item.notableItems}
        </div>
      );
    }
  }

  if (item.type === "place") {
    if (item.category) rows.push(<DetailRow key="cat" label="Category" value={item.category} />);
    if (item.description) {
      rows.push(
        <div key="desc" className="text-xs" style={{ color: "var(--color-text-secondary)" }}>
          {item.description}
        </div>
      );
    }
  }

  return (
    <div
      className="mt-1 mx-1 rounded-lg p-3"
      style={{ backgroundColor: "var(--color-surface-sunken)", borderLeft: `3px solid ${ACCENT}` }}
    >
      <div className="flex flex-col gap-1.5">
        {rows.length > 0 ? rows : (
          <p className="text-xs" style={{ color: "var(--color-text-dim)" }}>No additional details available.</p>
        )}
      </div>
    </div>
  );
}

// ==================== LIST ROW ====================

function CatalogRow({ item, listing, insight, paidQueue, browseOnly, alreadyAdded, wantedBy, selected, pending, onSelect, onAdd, onRemove }: {
  item: ParkDataItem;
  /** How it's listed for the trip's days */
  listing: ItemListing;
  insight?: RideInsight;
  paidQueue: string;
  /** Another resort, browsed before trips can include it: no + Pick */
  browseOnly: boolean;
  alreadyAdded: boolean;
  /** Other people on the trip who already have this in their plan, e.g. "Dana, Sam". */
  wantedBy?: string;
  selected: boolean;
  pending: boolean;
  onSelect: () => void;
  onAdd: () => void;
  onRemove: () => void;
}) {
  const tab = TABS.find((t) => t.id === item.type);
  return (
    <div>
      {/* Clickable row — clicking anywhere except the + Pick button toggles the detail */}
      <div
        role="button"
        tabIndex={0}
        onClick={onSelect}
        onKeyDown={(e) => e.key === "Enter" && onSelect()}
        className="flex items-center gap-2 px-3 py-2 rounded-lg cursor-pointer transition-colors"
        style={{
          backgroundColor: alreadyAdded
            ? `color-mix(in srgb, ${ACCENT} 8%, transparent)`
            : selected
            ? `color-mix(in srgb, ${ACCENT} 10%, transparent)`
            : "var(--color-surface-sunken)",
          borderLeft: alreadyAdded
            ? `3px solid ${ACCENT}`
            : selected
            ? `3px solid ${ACCENT}`
            : "3px solid transparent",
        }}
      >
        {/* Icon */}
        <span className="text-sm flex-shrink-0" style={{ opacity: listing.dimmed ? 0.5 : 1 }}>{tab?.icon}</span>

        {/* Name + land */}
        <div className="flex-1 min-w-0">
          <p
            className="text-sm truncate font-medium"
            style={{ color: alreadyAdded ? ACCENT : listing.dimmed ? "var(--color-text-dim)" : "var(--color-text-primary)" }}
          >
            {item.name}
          </p>
          <p className="text-[10px] truncate" style={{ color: "var(--color-text-dim)" }}>
            {item.land}
            {!listing.dimmed && listing.status !== "operating" && (
              <span
                className="ml-1.5 font-semibold capitalize"
                style={{ color: "var(--color-error)" }}
              >
                · {listing.status}
              </span>
            )}
          </p>
          {listing.label && (
            <p className="text-[10px] mt-0.5 font-medium" style={{ color: listing.warn ? "var(--color-error)" : "var(--color-text-secondary)" }}>
              {listing.label}
            </p>
          )}
          <RowChips chips={item.type === "ride" ? rideChips(item, insight, paidQueue) : otherChips(item)} />
          {wantedBy && (
            <p className="text-[10px] mt-1 truncate" style={{ color: "var(--color-text-muted)" }}>
              {alreadyAdded ? `Also wanted by ${wantedBy}` : `${wantedBy} ${wantedBy.includes(",") ? "want" : "wants"} this`}
            </p>
          )}
        </div>

        {/* Right side: + Pick button + expand chevron */}
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {browseOnly ? null : alreadyAdded ? (
            <div className="flex items-center gap-1">
              <span
                className="text-[10px] font-bold px-2.5 py-1 rounded-full"
                style={{
                  backgroundColor: `color-mix(in srgb, ${ACCENT} 18%, transparent)`,
                  color: ACCENT,
                }}
              >
                ✓ Picked
              </span>
              <button
                onClick={(e) => { e.stopPropagation(); onRemove(); }}
                disabled={pending}
                aria-label="Remove from Pick"
                title="Remove from Pick"
                className="flex items-center justify-center w-5 h-5 rounded-full text-[11px]
                           cursor-pointer transition-all duration-150 hover:opacity-100 opacity-50
                           hover:scale-110 disabled:cursor-not-allowed disabled:hover:scale-100"
                style={{
                  backgroundColor: "color-mix(in srgb, var(--color-error) 15%, transparent)",
                  color: "var(--color-error)",
                  opacity: pending ? 0.4 : undefined,
                }}
              >
                {pending ? "…" : "×"}
              </button>
            </div>
          ) : (
            <button
              onClick={(e) => { e.stopPropagation(); onAdd(); }}
              disabled={pending}
              className="text-[11px] font-semibold px-2.5 py-1 rounded-full flex-shrink-0
                         cursor-pointer transition-all duration-150 hover:brightness-110 active:scale-95
                         disabled:cursor-not-allowed disabled:hover:brightness-100 disabled:active:scale-100"
              style={{
                backgroundColor: ACCENT,
                color: "var(--color-bg-deep)",
                opacity: pending || listing.dimmed ? 0.6 : 1,
              }}
            >
              {pending ? "Adding…" : "+ Pick"}
            </button>
          )}
          <span
            className="text-[10px] w-4 text-center"
            style={{ color: selected ? ACCENT : "var(--color-text-dim)" }}
          >
            {selected ? "▲" : "▼"}
          </span>
        </div>
      </div>

      {selected && (
        <ItemDetail item={item} listing={listing} paidQueue={paidQueue} />
      )}
    </div>
  );
}

// ==================== RESORT SWITCHER ====================

function ResortSwitcher({ resorts, active, onChoose }: {
  resorts: ResortConfig[];
  active: string;
  onChoose: (id: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5 mb-2 shrink-0" role="group" aria-label="Resort">
      {resorts.map((r) => {
        const isActive = r.id === active;
        return (
          <button
            key={r.id}
            type="button"
            onClick={() => onChoose(r.id)}
            aria-pressed={isActive}
            className="text-[11px] font-semibold px-2.5 py-1 rounded-full cursor-pointer transition-colors"
            style={{
              backgroundColor: isActive ? `color-mix(in srgb, ${ACCENT} 18%, transparent)` : "var(--color-surface-raised)",
              color: isActive ? ACCENT : "var(--color-text-muted)",
              border: `1px solid ${isActive ? ACCENT : "var(--color-border-subtle)"}`,
            }}
          >
            {r.name}
            {r.status !== "live" && (
              <span className="ml-1 text-[9px] font-normal uppercase tracking-wide" style={{ color: "var(--color-text-dim)" }}>
                preview
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// ==================== MAIN COMPONENT ====================

interface CatalogBrowserProps {
  /**
   * "inline" (default): a collapsible block above the wish list, results
   * hidden until "Show results" is tapped — used on narrow screens.
   * "panel": the Plan page's right-hand column on wide screens — results are
   * always visible and the list fills the available height, scrolling on its
   * own so the wish list beside it stays put.
   */
  variant?: "inline" | "panel";
}

export default function CatalogBrowser({ variant = "inline" }: CatalogBrowserProps) {
  const isPanel = variant === "panel";
  const { currentTrip } = useTrips();
  // The trip's resorts (Edit Trip › Resorts), else Disneyland Resort; all of them with no trip
  // "none" until the trip loads: no trip offers every resort, a Disneyland-only trip just one
  const tripResortKey = currentTrip ? tripResortIds(currentTrip).join(",") : "none";
  const resorts = useMemo(() => resortsForTrip(catalogResorts(), currentTrip), [tripResortKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [resortId, setResortId] = useState(DEFAULT_RESORT_ID);
  // The last resort browsed when the trip has it, else the trip's first (on the client: localStorage isn't there when the page is built)
  useEffect(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem(CATALOG_RESORT_KEY); } catch { /* localStorage blocked */ }
    setResortId(saved && resorts.some((r) => r.id === saved) ? saved : resorts[0].id);
  }, [resorts]);
  const resort = getResort(resortId);
  const isOtherResort = resortId !== DEFAULT_RESORT_ID;
  // Another resort's items go on a trip that visits it; browsing one without a trip adds nothing
  const browseOnly = isOtherResort && !(currentTrip && tripResortIds(currentTrip).includes(resortId));
  const paidQueue = paidQueueLabel(resortId);
  const parkOrder = useMemo(() => (isOtherResort && resort ? resortParkNames(resort) : PARK_DISPLAY_ORDER), [isOtherResort, resort]);
  const { items, loading, error: loadError } = useParkData(resortId);
  const { allWishes, addOrSelectWish, addWish, unselectWish } = useTripWishes();
  const { currentUserId } = useAppStore();
  const { userMap } = useUsers();
  const myUid = auth.currentUser?.uid;

  const [expandedState, setExpanded] = useState(false);
  const expanded = isPanel || expandedState;
  // Opens on the type Pick is filtered to (a Dining quick trip opens it on Dining)
  const [activeTab, setActiveTab] = useState<TabType>(() => {
    const tags = useAppStore.getState().wishFilters.selectedTags;
    return (tags.length === 1 && TAB_FOR_TAG[tags[0]]) || "ride";
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [showScheduleTip, setShowScheduleTip] = useState(false);
  const [parksExpanded, setParksExpanded] = useState(false);
  const [selectedParks, setSelectedParks] = useState<Set<string>>(new Set());
  const [rideSort, setRideSort] = useState<"az" | "wait">("az");
  const [insights, setInsights] = useState<Map<string, RideInsight>>(new Map());
  // Places tab: pinning a new place instead of browsing, and the last one added
  const [pinning, setPinning] = useState(false);
  const [addedPlace, setAddedPlace] = useState<string | null>(null);
  const browsing = !pinning;

  // Historical wait + reliability stats (cached 24h by park-data.ts). Rows
  // simply render without those chips until this resolves, or if either
  // file is unavailable.
  useEffect(() => {
    let cancelled = false;
    setInsights(new Map());
    getResortRideStats(resortId).then(({ waits, reliability }) => {
      if (cancelled) return;
      const map = new Map<string, RideInsight>();
      for (const [id, r] of Object.entries(waits?.rides ?? {})) {
        map.set(id, { weekdayWait: r.weekday?.medianWaitMinutes, weekendWait: r.weekend?.medianWaitMinutes });
      }
      for (const [id, r] of Object.entries(reliability?.rides ?? {})) {
        map.set(id, { ...map.get(id), breakdownPct: r.oddsOfBreakdownPct });
      }
      setInsights(map);
    }).catch((err) => console.error("[CatalogBrowser] stats load failed:", err));
    return () => { cancelled = true; };
  }, [resortId]);

  const chooseResort = (id: string) => {
    if (id === resortId) return;
    setResortId(id);
    setSelectedId(null); setSearchQuery(""); setSelectedParks(new Set()); setPinning(false); setAddedPlace(null);
    try { localStorage.setItem(CATALOG_RESORT_KEY, id); } catch { /* not remembered; harmless */ }
  };

  // Map parkDataId → wish.id so we can unselect by wish ID
  const parkDataIdToWishId = useMemo(() => {
    const map = new Map<string, string>();
    for (const w of allWishes) {
      if (w.parkDataId) map.set(w.parkDataId, w.id);
    }
    return map;
  }, [allWishes]);

  // "Picked" (✓) is per person: a selection can be shared by several people on
  // the trip (shared/selection-owners.ts), so check the current person is one
  // of its owners, and list the others by name.
  const { addedParkDataIds, wantedByParkDataId } = useMemo(() => {
    const me = { userId: currentUserId };
    const added = new Set<string>();
    const wantedBy = new Map<string, string>();
    for (const w of allWishes) {
      if (!w.parkDataId) continue;
      if (hasOwner(w, me, myUid)) added.add(w.parkDataId);
      const names = w.owners
        .filter((o) => !isSameOwner(o, me, myUid))
        .map((o) => resolveOwnerBadge(o, { userMap, members: currentTrip?.members, myUid })?.name)
        .filter((n): n is string => !!n);
      if (names.length > 0) wantedBy.set(w.parkDataId, names.join(", "));
    }
    return { addedParkDataIds: added, wantedByParkDataId: wantedBy };
  }, [allWishes, currentUserId, myUid, userMap, currentTrip?.members]);

  const tabItems = useMemo(
    () => items.filter((item) => item.type === activeTab),
    [items, activeTab]
  );

  // Parks present in the current tab — independent of search text, so the
  // chip list doesn't shift around as the user types.
  const availableParks = useMemo(() => {
    const set = new Set(tabItems.map((item) => item.park));
    return Array.from(set).sort((a, b) => {
      const idxA = parkOrder.indexOf(a);
      const idxB = parkOrder.indexOf(b);
      return (idxA === -1 ? Infinity : idxA) - (idxB === -1 ? Infinity : idxB);
    });
  }, [tabItems, parkOrder]);

  const toggleParkFilter = (park: string) => {
    setSelectedParks((prev) => {
      const next = new Set(prev);
      if (next.has(park)) next.delete(park);
      else next.add(park);
      return next;
    });
  };

  // The trip's days decide what's there: closed for all of them is hidden, for some is labelled
  const days = useMemo(() => tripDays(currentTrip), [currentTrip]);
  const listing = useItemListing(days);
  const isShown = useCatalogStatusFilter(listing);

  const matches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let result = tabItems;
    if (selectedParks.size > 0) {
      result = result.filter((item) => selectedParks.has(item.park));
    }
    if (q) {
      result = result.filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          item.land.toLowerCase().includes(q)
      );
    }
    return result;
  }, [tabItems, searchQuery, selectedParks]);
  const filteredItems = useMemo(() => matches.filter(isShown), [matches, isShown]);
  const hiddenAway = filteredItems.length === 0 ? matches.filter((i) => listing(i).notAvailable).length : 0;

  const groupedByPark = useMemo(() => {
    const groups: Record<string, ParkDataItem[]> = {};
    for (const item of filteredItems) {
      if (!groups[item.park]) groups[item.park] = [];
      groups[item.park].push(item);
    }
    if (activeTab === "ride" && rideSort === "wait") {
      // Shortest typical wait first; rides with no wait history go last.
      const key = (item: ParkDataItem) => typicalWait(insights.get(item.id)) ?? Infinity;
      for (const list of Object.values(groups)) list.sort((a, b) => key(a) - key(b) || a.name.localeCompare(b.name));
    }
    return groups;
  }, [filteredItems, activeTab, rideSort, insights]);

  const withPending = async (itemId: string, op: () => Promise<void>) => {
    setPendingIds((prev) => new Set(prev).add(itemId));
    try {
      await op();
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(itemId);
        return next;
      });
    }
  };

  const handleAdd = (item: ParkDataItem) => withPending(item.id, async () => {
    // addOrSelectWish reuses an existing wish for this catalog item rather
    // than creating a duplicate — the existence check and the write happen
    // in one transaction, so this is safe even if this fires twice in a row.
    const tag = PARK_DATA_TYPE_TO_TAG[item.type];
    await addOrSelectWish({
      title: item.name,
      tags: [tag],
      priority: "B",
      parkDataId: item.id,
      parkDataName: item.name,
      park: item.park,
      land: item.land,
    });

    if (tag === "shows" || tag === "eats") {
      try {
        if (!localStorage.getItem(SCHEDULE_TIP_SEEN_KEY)) {
          setShowScheduleTip(true);
        }
      } catch {
        // localStorage blocked — skip the tip rather than show it every time
      }
    }
  });

  const handleRemove = (item: ParkDataItem) => withPending(item.id, async () => {
    const wishId = parkDataIdToWishId.get(item.id);
    if (wishId) await unselectWish(wishId);
  });

  // A pinned place goes on the trip's plan as a Place wish, like Preview's
  // Add to Day › Pin a new place (without putting it on a day).
  const handleAddNewPlace = async (name: string, point: PickedPoint) => {
    const wishId = await addWish({
      title: name,
      tags: ["place"],
      priority: "B",
      park: point.parkLand?.park,
      land: point.parkLand?.land,
      latitude: point.lat,
      longitude: point.lng,
    });
    if (!wishId) return;
    setPinning(false);
    setAddedPlace(name);
  };

  const totalCount = useMemo(() => items.length, [items]);

  // The first load shows nothing, as before; switching resorts keeps the browser and says it's loading
  if (loading && !isOtherResort && items.length === 0) return null;

  return (
    <div className={isPanel ? "flex flex-col h-full min-h-0" : "mb-6"}>
      {/* Heading */}
      <div
        className="flex items-center gap-2 text-sm font-semibold mb-2 shrink-0"
        style={{ color: ACCENT }}
      >
        <span>🏰 {isPanel ? "Add from the Park Catalog" : "Browse Park Catalog"}</span>
        <span className="text-xs" style={{ color: "var(--color-text-dim)" }}>
          ({totalCount})
        </span>
      </div>

      {resorts.length > 1 && (
        <ResortSwitcher resorts={resorts} active={resortId} onChoose={chooseResort} />
      )}
      {isOtherResort && resort && (
        <p className="text-[11px] mb-2 shrink-0" style={{ color: "var(--color-text-muted)" }}>
          {browseOnly
            ? <>Preview: browse {resort.name}&rsquo;s rides, shows, dining, shops and places.</>
            : <>Preview: {resort.name} is planned here in the Planner. ParQwish Pal shows its items in a later version.</>}
        </p>
      )}
      <div
        className={`rounded-xl border ${isPanel ? "flex flex-col flex-1 min-h-0" : ""}`}
        style={{
          backgroundColor: "var(--color-bg-card)",
          borderColor: "var(--color-border-subtle)",
        }}
      >
        {/* Tabs — always visible */}
        <div
          className="flex border-b"
          style={{ borderColor: "var(--color-border-subtle)" }}
          role="tablist"
          aria-label="Park catalog categories"
        >
          {TABS.map((tab) => {
            const count = items.filter((i) => i.type === tab.id).length;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => { setActiveTab(tab.id); setSelectedId(null); setSearchQuery(""); setSelectedParks(new Set()); setPinning(false); setAddedPlace(null); }}
                role="tab"
                aria-selected={isActive}
                className="flex-1 flex flex-col items-center py-2.5 text-xs font-medium
                           cursor-pointer transition-all duration-150"
                style={{
                  color: isActive ? ACCENT : "var(--color-text-muted)",
                  borderBottom: isActive ? `2px solid ${ACCENT}` : "2px solid transparent",
                  backgroundColor: isActive
                    ? `color-mix(in srgb, ${ACCENT} 6%, transparent)`
                    : "transparent",
                }}
              >
                <span className="text-base leading-none mb-0.5" aria-hidden="true">{tab.icon}</span>
                <span>{tab.label}</span>
                <span
                  className="text-[9px] mt-0.5"
                  style={{ color: isActive ? ACCENT : "var(--color-text-dim)" }}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Places: pin one that isn't in the catalog */}
        {activeTab === "place" && !isOtherResort && (
          <div className="px-3 pt-3">
            <button
              type="button"
              onClick={() => { setPinning((v) => !v); setAddedPlace(null); setSelectedId(null); }}
              aria-expanded={pinning}
              className="w-full px-3 py-2 rounded-lg text-xs font-semibold text-left cursor-pointer"
              style={{
                color: ACCENT,
                backgroundColor: `color-mix(in srgb, ${ACCENT} ${pinning ? 18 : 8}%, transparent)`,
                border: `1px dashed color-mix(in srgb, ${ACCENT} 50%, transparent)`,
              }}
            >
              {pinning ? "▾" : "+"} Pin a new place on the map
            </button>
            {addedPlace && !pinning && (
              <p role="status" className="text-[11px] mt-1.5" style={{ color: "var(--color-text-secondary)" }}>
                📍 Added &ldquo;{addedPlace}&rdquo; to your plan.
              </p>
            )}
          </div>
        )}

        {pinning && (
          <CatalogNewPlace accent={ACCENT} onAdd={handleAddNewPlace} onCancel={() => setPinning(false)} />
        )}

        {/* Search — visible unless pinning a new place */}
        {browsing && <div className="px-3 pt-3 pb-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => { setSearchQuery(e.target.value); setSelectedId(null); }}
            placeholder={`Search ${TABS.find((t) => t.id === activeTab)?.label.toLowerCase()}…`}
            aria-label={`Search ${activeTab}s`}
            className="w-full px-3 py-1.5 rounded-lg text-xs outline-none border transition-colors"
            style={{
              backgroundColor: "var(--color-surface-sunken)",
              color: "var(--color-text-primary)",
              borderColor: "var(--color-border-input)",
            }}
          />
        </div>}

        {/* Status — untick Closed or Seasonal for a shorter list */}
        {browsing && expanded && (
          <div className="px-3 pb-2">
            <CatalogStatusFilter items={tabItems} listing={listing} accent={ACCENT} onChange={() => setSelectedId(null)} />
          </div>
        )}

        {/* Ride sort — alphabetical, or shortest typical wait first */}
        {activeTab === "ride" && expanded && insights.size > 0 && (
          <div className="flex items-center gap-1.5 px-3 pb-2 text-[10px]" role="group" aria-label="Sort rides">
            <span style={{ color: "var(--color-text-dim)" }}>Sort:</span>
            {([["az", "A\u2013Z"], ["wait", "Shortest typical wait"]] as const).map(([id, label]) => {
              const active = rideSort === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setRideSort(id)}
                  aria-pressed={active}
                  className="px-2 py-0.5 rounded-full cursor-pointer transition-colors"
                  style={{
                    backgroundColor: active ? `color-mix(in srgb, ${ACCENT} 18%, transparent)` : "transparent",
                    color: active ? ACCENT : "var(--color-text-muted)",
                    border: `1px solid ${active ? ACCENT : "var(--color-border-subtle)"}`,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}

        {/* Typical waits from an older deployed copy, or not loaded at all (data-sources.ts) */}
        {activeTab === "ride" && expanded && !isOtherResort && <DataSourceNote source="waitTimeStats" className="px-3 pb-2" />}

        {/* List toggle — list itself collapses by default (inline only;
            the panel always shows results) */}
        {browsing && !isPanel && <button
          onClick={() => { setExpanded(!expanded); setSelectedId(null); }}
          aria-expanded={expanded}
          className="flex items-center gap-2 w-full px-3 py-2 text-xs font-semibold cursor-pointer
                     transition-colors hover:opacity-80 border-t"
          style={{ color: ACCENT, borderColor: "var(--color-border-subtle)" }}
        >
          <span aria-hidden="true">{expanded ? "▼" : "▶"}</span>
          <span>{expanded ? "Hide results" : "Show results"}</span>
          <span className="text-[10px]" style={{ color: "var(--color-text-dim)" }}>
            ({filteredItems.length})
          </span>
        </button>}

        {browsing && expanded && availableParks.length > 1 && (
          <div className="border-t" style={{ borderColor: "var(--color-border-subtle)" }}>
            <button
              onClick={() => setParksExpanded(!parksExpanded)}
              className="flex items-center gap-2 w-full pl-6 pr-3 py-1.5 text-[11px] font-semibold cursor-pointer
                         transition-colors hover:opacity-80"
              style={{ color: "var(--color-text-dim)" }}
            >
              <span>{parksExpanded ? "▼" : "▶"}</span>
              <span>Parks</span>
              {selectedParks.size > 0 && (
                <span className="text-[10px]" style={{ color: ACCENT }}>
                  ({selectedParks.size} selected)
                </span>
              )}
            </button>

            {parksExpanded && (
              <div className="flex flex-wrap items-center gap-1.5 pl-6 pr-3 pb-2">
                {availableParks.map((park) => {
                  const isSelected = selectedParks.has(park);
                  return (
                    <button
                      key={park}
                      onClick={() => toggleParkFilter(park)}
                      className="text-[10px] font-medium px-2.5 py-1 rounded-full cursor-pointer transition-colors"
                      style={{
                        backgroundColor: isSelected
                          ? `color-mix(in srgb, ${ACCENT} 18%, transparent)`
                          : "var(--color-surface-raised)",
                        color: isSelected ? ACCENT : "var(--color-text-muted)",
                        border: `1px solid ${isSelected ? ACCENT : "var(--color-border-subtle)"}`,
                      }}
                    >
                      {park}
                    </button>
                  );
                })}
                {selectedParks.size > 0 && (
                  <button
                    onClick={() => setSelectedParks(new Set())}
                    className="text-[10px] px-2 py-1 cursor-pointer transition-colors hover:opacity-80"
                    style={{ color: "var(--color-text-dim)" }}
                  >
                    Clear
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {browsing && expanded && (
          <div className={`px-3 pb-3 overflow-y-auto flex flex-col gap-4 ${isPanel ? "flex-1 min-h-0 pt-1" : "max-h-[480px]"}`}>
            {loading ? (
              <p role="status" className="text-xs text-center py-4" style={{ color: "var(--color-text-dim)" }}>
                Loading {resort?.name ?? "the park catalog"}&hellip;
              </p>
            ) : loadError ? (
              <p role="alert" className="text-xs text-center py-4" style={{ color: "var(--color-error)" }}>
                {resort?.name ?? "This resort"}&rsquo;s catalog couldn&rsquo;t be loaded. Check the connection and choose it again.
              </p>
            ) : Object.entries(groupedByPark).length === 0 ? (
              <p className="text-xs text-center py-4" style={{ color: "var(--color-text-dim)" }}>
                {searchQuery.trim() ? <>No results for &ldquo;{searchQuery}&rdquo;</> : "Nothing to show with these filters"}
                {hiddenAway > 0 && <span className="block mt-1">{notAvailableHint(hiddenAway)}</span>}
              </p>
            ) : (
              Object.entries(groupedByPark)
                .sort(([parkA], [parkB]) => {
                  const idxA = parkOrder.indexOf(parkA);
                  const idxB = parkOrder.indexOf(parkB);
                  return (idxA === -1 ? Infinity : idxA) - (idxB === -1 ? Infinity : idxB);
                })
                .map(([park, parkItems]) => (
                <div key={park}>
                  <h4
                    className="text-[10px] font-semibold uppercase tracking-wider mb-1.5 px-1"
                    style={{ color: "var(--color-text-dim)" }}
                  >
                    {park} &middot; {parkItems.length}
                  </h4>
                  <div className="flex flex-col gap-1">
                    {parkItems.map((item) => (
                      <CatalogRow
                        key={item.id}
                        item={item}
                        listing={listing(item)}
                        insight={insights.get(item.id)}
                        paidQueue={paidQueue}
                        browseOnly={browseOnly}
                        alreadyAdded={addedParkDataIds.has(item.id)}
                        wantedBy={wantedByParkDataId.get(item.id)}
                        selected={selectedId === item.id}
                        pending={pendingIds.has(item.id)}
                        onSelect={() => setSelectedId(selectedId === item.id ? null : item.id)}
                        onAdd={() => handleAdd(item)}
                        onRemove={() => handleRemove(item)}
                      />
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      <ScheduleTipModal
        visible={showScheduleTip}
        onClose={() => {
          setShowScheduleTip(false);
          try {
            localStorage.setItem(SCHEDULE_TIP_SEEN_KEY, "1");
          } catch {
            // ignore — worst case the tip shows again next time
          }
        }}
      />
    </div>
  );
}
