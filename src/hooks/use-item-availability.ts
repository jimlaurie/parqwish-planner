"use client";

// ==================== ITEM AVAILABILITY ====================
// lib/item-availability.ts with today's date and the showtimes' day filled
// in: how to list a park item for the days being planned, and what to say on
// one that's already on Pick or Plan (which always stays).

import { useCallback, useEffect, useState } from "react";
import { useShowSchedules } from "@/hooks/use-show-schedules";
import { parkToday } from "@/lib/dates";
import { listItem, type ItemListing, type PlannedDays } from "@/lib/item-availability";
import type { ParkDataItem } from "@/lib/park-data";
import { getResortParkData } from "@/lib/resort-park-data";
import { DEFAULT_RESORT_ID } from "@shared/constants/resorts";

export type ListItem = (item: ParkDataItem) => ItemListing;

/** How to list each park item for `days` (keep the array's identity between renders: useMemo). */
export function useItemListing(days: PlannedDays): ListItem {
  const { syncedOn } = useShowSchedules();
  const today = parkToday();
  return useCallback((item) => listItem(item, days, { today, showtimesOn: syncedOn }), [days, today, syncedOn]);
}

const NO_ITEMS = new Map<string, ParkDataItem>();

/** The resorts' park items by id. One that can't be loaded is logged and left out: its items then say nothing. */
function useParkItems(resortIds: string[]): Map<string, ParkDataItem> {
  const [items, setItems] = useState(NO_ITEMS);
  const key = resortIds.join(",");
  useEffect(() => {
    let live = true;
    Promise.all(key.split(",").map((id) => getResortParkData(id).catch((err) => {
      console.error(`[item-availability] ${id}'s park data didn't load:`, err);
      return [];
    }))).then((lists) => { if (live) setItems(new Map(lists.flat().map((i) => [i.id, i]))); });
    return () => { live = false; };
  }, [key]);
  return items;
}

export interface ItemNotice { text: string; warn: boolean }

interface PlannedItem { parkDataId?: string; title: string; completed?: boolean }

export type NoticeFor = (item: PlannedItem) => ItemNotice | null;

/**
 * What to say on an item already chosen, or null: "Closed Feb 2–5 of your
 * trip". Items that aren't the park item itself (a gift from a shop) name the
 * place. Nothing on one that's done.
 */
export function useItemNotice(days: PlannedDays, resortIds: string[] = [DEFAULT_RESORT_ID]): NoticeFor {
  const byId = useParkItems(resortIds);
  const listing = useItemListing(days);
  const today = parkToday();
  return useCallback((planned) => {
    const item = planned.parkDataId && !planned.completed ? byId.get(planned.parkDataId) : undefined;
    // Without dates there's nothing to say about the day: `status` is today's
    if (!item || !(item.dates || item.someDays) || !days?.some((d) => d >= today)) return null;
    const { label, warn } = listing(item);
    if (!label) return null;
    const sameName = item.name.toLowerCase() === planned.title.trim().toLowerCase();
    return { text: sameName ? label : `${item.name}: ${label}`, warn };
  }, [byId, listing, days, today]);
}
