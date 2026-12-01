"use client";

import { useEffect, useMemo, useState } from "react";
import { getAttractionCoords, type CoordMaps } from "@/lib/park-data";
import { itemLand } from "@/lib/item-land";

/**
 * The items with `land` filled in from park data where they have none
 * (src/lib/item-land.ts), for display: maps, badges and the land filter.
 * Edits still go through the stored items.
 */
export function useItemLands<T extends { land?: string; parkDataId?: string; title: string }>(items: T[]): T[] {
  const [coords, setCoords] = useState<CoordMaps | null>(null);
  useEffect(() => {
    let live = true;
    getAttractionCoords().then((c) => { if (live) setCoords(c); })
      .catch((err) => console.error("[item-lands] park data coordinates unavailable:", err));
    return () => { live = false; };
  }, []);
  return useMemo(() => items.map((item) => {
    const land = itemLand(item, coords);
    return land === item.land ? item : { ...item, land };
  }), [items, coords]);
}
