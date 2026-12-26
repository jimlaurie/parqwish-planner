"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import {
  DndContext,
  type DragEndEvent,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  DragOverlay,
} from "@dnd-kit/core";
import { useAppStore } from "@/lib/store";
import { useTrips } from "@/hooks/use-trips";
import { useDayItems } from "@/hooks/use-day-items";
import { usePlayPool, type PoolItem, POOL_TYPE_TO_DAY_ITEM_TYPE } from "@/hooks/use-play-pool";
import { useTripWishes } from "@/hooks/use-trip-wishes";
import { PARK_DATA_TYPE_TO_TAG, type ParkDataItem } from "@/lib/park-data";
import type { CatalogSelection } from "@/components/play/CatalogPicker";
import type { DayItemType } from "@shared/types/day-item";
import { useUsers } from "@/hooks/use-users";
import { useIsDesktop } from "@/hooks/use-is-desktop";
import { useItemLands } from "@/hooks/use-item-lands";
import { auth } from "@/lib/auth";
import type { DayItemRecord } from "@/lib/db";
import { DAY_ITEM_TYPE_ICONS } from "@shared/types/day-item";
import { useShowSchedules } from "@/hooks/use-show-schedules";
import { useItemNotice } from "@/hooks/use-item-availability";
import { showtimeInSlot, slotMarks, type ShowSchedule } from "@/lib/showtimes";
import { ShowtimeMarksContext, type ShowtimeDragHints } from "@/components/play/ShowtimeMarks";
import PlayHeader from "@/components/play/PlayHeader";
import DatePickerBar from "@/components/play/DatePickerBar";
import ParkHoursLine from "@/components/play/ParkHoursLine";
import DayWeatherLine from "@/components/weather/DayWeatherLine";
import ParkAlertBanner from "@/components/play/ParkAlertBanner";
import DayTravelPanel from "@/components/play/DayTravelPanel";
import PlayDesktopLayout from "@/components/play/PlayDesktopLayout";
import PlayMobileLayout from "@/components/play/PlayMobileLayout";
import DayItemEditModal from "@/components/play/DayItemEditModal";
import AddDayItemModal from "@/components/play/AddDayItemModal";
import CollectionDayPanel from "@/components/collection/CollectionDayPanel";
import DayResortPicker from "@/components/play/DayResortPicker";
import { dayResortFor, onDayResort } from "@/lib/trip-resorts";
import { DEFAULT_RESORT_ID } from "@shared/constants/resorts";
import { COLLECTIONS_AVAILABLE } from "@/lib/feature-flags";

type MobileTab = "pool" | "timeline";

const CATALOG_TYPE_TO_DAY_ITEM_TYPE: Record<ParkDataItem["type"], DayItemType> = {
  ride: "ride",
  show: "show",
  dining: "dining",
  shop: "shopping",
  place: "place",
};

export default function PreviewPage() {
  const router = useRouter();
  const isDesktop = useIsDesktop();
  const {
    _hasHydrated,
    currentTripId,
    selectedPlayDate,
    setSelectedPlayDate,
    timelineTypeFilter,
  } = useAppStore();
  const { currentTrip } = useTrips();
  const { userMap } = useUsers();

  const {
    items,
    stats,
    addItem,
    removeItem,
    updateItem,
    toggleCompleted,
    moveItem,
    loading: dayItemsLoading,
  } = useDayItems(selectedPlayDate);

  const { poolItems: tripPoolItems, loading: poolLoading } = usePlayPool(selectedPlayDate);
  // The day's resort (Preview's resort chip): its park items, plus everything that isn't a park item
  const dayResort = dayResortFor(currentTrip, selectedPlayDate);
  const poolItems = useMemo(
    () => tripPoolItems.filter((p) => onDayResort(p.parkDataId, dayResort)),
    [tripPoolItems, dayResort]
  );

  // What each item's dates mean for the day: it stays, with a warning if it isn't there
  const noticeDays = useMemo(() => (selectedPlayDate ? [selectedPlayDate] : null), [selectedPlayDate]);
  const getNotice = useItemNotice(noticeDays, [dayResort]);

  const [mobileTab, setMobileTab] = useState<MobileTab>("timeline");
  const [addModalVisible, setAddModalVisible] = useState(false);
  const [addModalInitialTime, setAddModalInitialTime] = useState<string | undefined>(undefined);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [activeDragPoolItem, setActiveDragPoolItem] = useState<PoolItem | null>(null);
  const [activeDragDayItem, setActiveDragDayItem] = useState<DayItemRecord | null>(null);

  const { allWishes, addOrSelectWish, addWish } = useTripWishes();
  const { findShow, findSchedule } = useShowSchedules(selectedPlayDate);

  // ==================== SHOWTIMES ====================
  // A show placed on a slot takes the listed showtime inside that slot (a
  // 1:10 show dropped on 1:00 gets 1:10) and the show's length. Other times
  // stay allowed: the times are the day's own, or for a later day those of
  // recent same weekdays, a guide (lib/showtimes.ts).

  /** The time and length to give a show placed on `slot`; unchanged for anything else. */
  const placeOnSlot = useCallback(
    (schedule: ShowSchedule | null, slot: string | undefined, durationMinutes?: number) => ({
      scheduledTime: (slot && showtimeInSlot(schedule, slot)) || slot,
      durationMinutes: durationMinutes ?? schedule?.duration,
    }),
    []
  );

  // The dragged item's showtimes, marked on the timeline (ShowtimeMarks.tsx)
  const showtimeHints = useMemo((): ShowtimeDragHints | null => {
    const dragged = activeDragPoolItem ?? activeDragDayItem;
    if (!dragged) return null;
    const show = findShow(dragged.parkDataId, dragged.title);
    if (!show) return null;
    return { showTitle: dragged.title, marks: slotMarks(show.schedule), note: show.note };
  }, [activeDragPoolItem, activeDragDayItem, findShow]);

  // The open item's showtimes, for the edit dialog's chips
  const editingShowtimes = useCallback(
    (item: DayItemRecord | null) => (item ? findShow(item.parkDataId, item.title) : null),
    [findShow]
  );

  // Park-data ids already on the plan — marked "In plan" in the Add to Day
  // modal's catalog view.
  const plannedParkDataIds = useMemo(
    () => new Set(allWishes.map((w) => w.parkDataId).filter((id): id is string => !!id)),
    [allWishes]
  );

  // Add to Day → Park catalog: put the pick on the trip's plan (reusing an
  // existing wish for the same catalog item), then on the timeline — the
  // same two steps as adding it on the Plan page and scheduling it here.
  const handleAddFromCatalog = useCallback(
    async (selection: CatalogSelection, scheduledTime?: string) => {
      if (selection.kind === "catalog") {
        const item = selection.item;
        const wishId = await addOrSelectWish({
          title: item.name,
          tags: [PARK_DATA_TYPE_TO_TAG[item.type]],
          priority: "B",
          parkDataId: item.id,
          parkDataName: item.name,
          park: item.park,
          land: item.land,
        });
        if (!wishId) return;
        // A time from the slot that was clicked snaps to a showtime in it
        const placed = scheduledTime === addModalInitialTime
          ? placeOnSlot(findSchedule(item.id, item.name), scheduledTime)
          : { scheduledTime, durationMinutes: findSchedule(item.id, item.name)?.duration };
        await addItem({
          title: item.name,
          itemType: CATALOG_TYPE_TO_DAY_ITEM_TYPE[item.type],
          ...placed,
          park: item.park,
          land: item.land,
          parkDataId: item.id,
          priority: "B",
          sourceId: wishId,
        });
      } else {
        const { name, point } = selection;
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
        await addItem({
          title: name,
          itemType: "place",
          scheduledTime,
          park: point.parkLand?.park,
          land: point.parkLand?.land,
          priority: "B",
          sourceId: wishId,
        });
      }
      setAddModalVisible(false);
    },
    [addOrSelectWish, addWish, addItem, addModalInitialTime, placeOnSlot, findSchedule]
  );

  // Derive editing item reactively from useDayItems
  const editingItem = useMemo(
    () => items.find((i) => i.id === editingItemId) ?? null,
    [items, editingItemId]
  );

  // The category filter narrows what the Timeline and map display — the
  // underlying day plan (and drag/drop targets) are untouched, since
  // handleDragEnd resolves items via poolItems/parsed drag ids, not this
  // array.
  const visibleItems = useMemo(
    () => (timelineTypeFilter ? items.filter((i) => timelineTypeFilter.includes(i.itemType)) : items),
    [items, timelineTypeFilter]
  );
  // Lands from park data where items have none, so the phone's map shows a
  // badge for every item and a land tap finds them (desktop's map did already)
  const shownItems = useItemLands(visibleItems);

  // DnD sensors
  const pointerSensor = useSensor(PointerSensor, { activationConstraint: { distance: 8 } });
  const touchSensor = useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } });
  const sensors = useSensors(pointerSensor, touchSensor);

  // Redirect if no trip
  useEffect(() => {
    if (!_hasHydrated || currentTripId) return;
    const timer = setTimeout(() => {
      if (!useAppStore.getState().currentTripId) router.push("/");
    }, 300);
    return () => clearTimeout(timer);
  }, [_hasHydrated, currentTripId, router]);

  // Auto-select first date
  useEffect(() => {
    if (currentTrip && !selectedPlayDate) setSelectedPlayDate(currentTrip.startDate);
  }, [currentTrip, selectedPlayDate, setSelectedPlayDate]);

  // ==================== HANDLERS ====================

  const handleDragStart = useCallback((event: {
    active: { id: string | number; data: { current?: { poolItem?: PoolItem; timelineItem?: DayItemRecord } } }
  }) => {
    const poolItem = event.active.data.current?.poolItem;
    const dayItem  = event.active.data.current?.timelineItem;
    if (poolItem) { setActiveDragPoolItem(poolItem); setActiveDragDayItem(null); }
    else if (dayItem) { setActiveDragDayItem(dayItem); setActiveDragPoolItem(null); }
  }, []);

  const handleDragEnd = useCallback(async (event: DragEndEvent) => {
    setActiveDragPoolItem(null);
    setActiveDragDayItem(null);
    const { active, over } = event;
    if (!over) return;

    const overId   = String(over.id);
    const activeId = String(active.id);

    // Resolve target time: "slot__anytime" → undefined, "slot__HH:MM" → "HH:MM"
    if (!overId.startsWith("slot__")) return;
    const slotSuffix = overId.replace("slot__", "");
    const targetTime = slotSuffix === "anytime" ? undefined : slotSuffix;

    if (activeId.startsWith("pool__")) {
      // Pool item dropped onto timeline slot
      const parts = activeId.split("__");
      const sourceType = parts[1] as PoolItem["sourceType"];
      const sourceId   = parts[2];
      const poolItem = poolItems.find((p) => p.id === sourceId && p.sourceType === sourceType);
      if (!poolItem) return;

      await addItem({
        title:      poolItem.title,
        itemType:   POOL_TYPE_TO_DAY_ITEM_TYPE[poolItem.sourceType] ?? "wish",
        ...placeOnSlot(findSchedule(poolItem.parkDataId, poolItem.title), targetTime),
        park:       poolItem.park,
        land:       poolItem.land,
        parkDataId: poolItem.parkDataId,
        priority:   poolItem.priority,
        sourceId:   poolItem.id,
      });
      return;
    }

    if (activeId.startsWith("timeline__")) {
      // Existing day item moved to a new slot
      const itemId = activeId.replace("timeline__", "");
      const dayItem = items.find((i) => i.id === itemId);
      const schedule = dayItem ? findSchedule(dayItem.parkDataId, dayItem.title) : null;
      await moveItem(itemId, placeOnSlot(schedule, targetTime).scheduledTime);
    }
  }, [poolItems, items, addItem, moveItem, placeOnSlot, findSchedule]);

  const handleScheduleReservation = useCallback(async (item: PoolItem) => {
    if (!item.reservationTime) return;
    let time24 = item.reservationTime;
    const match = item.reservationTime.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    if (match) {
      let hour = parseInt(match[1]);
      const min = match[2];
      const period = match[3].toUpperCase();
      if (period === "PM" && hour !== 12) hour += 12;
      if (period === "AM" && hour === 12) hour = 0;
      time24 = `${hour.toString().padStart(2, "0")}:${min}`;
    }
    await addItem({
      title:      item.title,
      itemType:   "dining",
      scheduledTime: time24,
      park:       item.park,
      land:       item.land,
      parkDataId: item.parkDataId,
      priority:   item.priority,
      sourceId:   item.id,
    });
  }, [addItem]);

  const handleQuickSchedule = useCallback(async (item: PoolItem) => {
    const now = new Date();
    let hour = now.getHours();
    let min = now.getMinutes() < 30 ? 30 : 0;
    if (min === 0) hour++;
    if (hour >= 23) { hour = 8; min = 0; }
    const time = `${hour.toString().padStart(2, "0")}:${min.toString().padStart(2, "0")}`;
    const schedule = findSchedule(item.parkDataId, item.title);

    await addItem({
      title:      item.title,
      itemType:   POOL_TYPE_TO_DAY_ITEM_TYPE[item.sourceType] ?? "wish",
      ...placeOnSlot(schedule, time, item.sourceType === "dining" ? 90 : schedule?.duration ?? 60),
      park:       item.park,
      land:       item.land,
      parkDataId: item.parkDataId,
      priority:   item.priority,
      sourceId:   item.id,
    });
  }, [addItem, placeOnSlot, findSchedule]);

  // "Quick add" — from clicking an empty time slot or Anytime + button
  const handleQuickAdd = useCallback((time: string) => {
    setAddModalInitialTime(time || undefined);
    setAddModalVisible(true);
  }, []);

  // Loading states
  if (!currentTripId || !currentTrip) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3">
        <div className="w-8 h-8 border-2 border-[var(--color-gold)] border-t-transparent rounded-full animate-spin" />
        <p className="text-sm" style={{ color: "var(--color-text-muted)" }}>Loading trip...</p>
      </div>
    );
  }

  if (dayItemsLoading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3">
        <div className="w-8 h-8 border-2 border-[var(--color-gold)] border-t-transparent rounded-full animate-spin" />
        <p className="text-sm" style={{ color: "var(--color-text-muted)" }}>Loading day plan...</p>
      </div>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      <ShowtimeMarksContext.Provider value={showtimeHints}>
      {/* Left-aligned with the same side padding as Plan and Prepare */}
      <main className="min-h-screen flex flex-col items-start px-6 py-6">
        {/* Header: name, day tabs and person on one row; counts, park hours and Analytics on the next */}
        <PlayHeader
          trip={currentTrip}
          stats={stats}
          dayTabs={<DatePickerBar startDate={currentTrip.startDate} endDate={currentTrip.endDate} inline trip={currentTrip} />}
          resort={<DayResortPicker trip={currentTrip} date={selectedPlayDate} />}
          hours={<>
            <ParkHoursLine date={selectedPlayDate} inline resortId={dayResort} />
            {/* The forecast is Disneyland's; another resort's comes with its weather files */}
            {dayResort === DEFAULT_RESORT_ID && <DayWeatherLine date={selectedPlayDate} />}
          </>}
        />

        {/* Changed hours or an alert from Admin for this day's resort; hidden when there are none */}
        <ParkAlertBanner date={selectedPlayDate} resortId={dayResort ?? DEFAULT_RESORT_ID} />

        {/* The day's flights, hotel check-in or check-out and transport (Edit Trip); hidden when there are none */}
        <DayTravelPanel trip={currentTrip} date={selectedPlayDate} />

        {/* The day's collection Wants and Trades (+ Day); hidden when there are none */}
        {COLLECTIONS_AVAILABLE && selectedPlayDate && <CollectionDayPanel date={selectedPlayDate} tripId={currentTrip.id} />}

        {/* Layout: Desktop vs Mobile */}
        {isDesktop ? (
          <PlayDesktopLayout
            items={shownItems}
            poolItems={poolItems}
            poolLoading={poolLoading}
            selectedDate={selectedPlayDate}
            userMap={userMap}
            members={currentTrip.members}
            myUid={auth.currentUser?.uid}
            onToggleCompleted={toggleCompleted}
            onEdit={setEditingItemId}
            onRemove={removeItem}
            onQuickAdd={handleQuickAdd}
            onScheduleReservation={handleScheduleReservation}
            onQuickSchedule={handleQuickSchedule}
            dayResort={dayResort}
            getNotice={getNotice}
          />
        ) : (
          <PlayMobileLayout
            items={shownItems}
            poolItems={poolItems}
            poolLoading={poolLoading}
            selectedDate={selectedPlayDate}
            userMap={userMap}
            members={currentTrip.members}
            myUid={auth.currentUser?.uid}
            mobileTab={mobileTab}
            onTabChange={setMobileTab}
            onToggleCompleted={toggleCompleted}
            onEdit={setEditingItemId}
            onRemove={removeItem}
            onQuickAdd={handleQuickAdd}
            onScheduleReservation={handleScheduleReservation}
            onQuickSchedule={handleQuickSchedule}
            dayResort={dayResort}
            getNotice={getNotice}
          />
        )}

        {/* Drag Overlay */}
        <DragOverlay>
          {activeDragPoolItem && (
            <div
              className="flex items-center gap-2 px-3 py-2 rounded-lg shadow-lg"
              style={{
                backgroundColor: "var(--color-accent-preview)",
                color: "var(--color-bg-deep)",
                opacity: 0.9,
              }}
            >
              <span className="text-sm">{activeDragPoolItem.icon}</span>
              <span className="text-xs font-medium">{activeDragPoolItem.title}</span>
            </div>
          )}
          {activeDragDayItem && (
            <div
              className="flex items-center gap-2 px-3 py-2 rounded-lg shadow-lg"
              style={{
                backgroundColor: "var(--color-bg-card)",
                border: "2px solid var(--color-accent-preview)",
                opacity: 0.9,
              }}
            >
              <span className="text-sm">
                {DAY_ITEM_TYPE_ICONS[activeDragDayItem.itemType] ?? "📌"}
              </span>
              <span className="text-xs font-medium" style={{ color: "var(--color-text-secondary)" }}>
                {activeDragDayItem.title}
              </span>
              <span className="text-[10px]" style={{ color: "var(--color-text-dim)" }}>
                {"→ Move"}
              </span>
            </div>
          )}
        </DragOverlay>
      </main>
      </ShowtimeMarksContext.Provider>

      {/* Edit Modal */}
      <DayItemEditModal
        visible={!!editingItemId}
        item={editingItem}
        showtimes={editingShowtimes(editingItem)}
        onClose={() => setEditingItemId(null)}
        onSave={async (id, updates) => { await updateItem(id, updates as Parameters<typeof updateItem>[1]); }}
        onRemove={async (id) => { await removeItem(id); }}
        onToggleCompleted={async (id) => { await toggleCompleted(id); }}
      />

      {/* Add Modal — outside DndContext to avoid pointer conflicts */}
      <AddDayItemModal
        visible={addModalVisible}
        initialTime={addModalInitialTime}
        poolItems={poolItems}
        onAdd={async (params) => {
          // Still the clicked slot's time: snap a show to its showtime in that slot
          const schedule = findSchedule(params.parkDataId, params.title);
          const placed = params.scheduledTime === addModalInitialTime
            ? placeOnSlot(schedule, params.scheduledTime, params.durationMinutes)
            : { scheduledTime: params.scheduledTime, durationMinutes: params.durationMinutes ?? schedule?.duration };
          await addItem({ ...params, ...placed });
          setAddModalVisible(false);
        }}
        onClose={() => setAddModalVisible(false)}
        onAddFromCatalog={handleAddFromCatalog}
        plannedParkDataIds={plannedParkDataIds}
        date={selectedPlayDate}
        getNotice={getNotice}
        resortId={dayResort}
      />
    </DndContext>
  );
}
