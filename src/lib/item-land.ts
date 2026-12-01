// ==================== AN ITEM'S LAND ====================
// The land a day item is in, for the Plan page's maps and land filter. Many
// items carry no land of their own (rides added from the catalog, Pal's
// synced items) or a park data name the maps don't draw ("Downtown Disney
// District", "Toy Story Parking"), so the phone's map showed no badge for
// them and a land tap found nothing. The desktop map already looked items
// up in park data; this gives both layouts the same answer. Pure.

import type { CoordMaps } from "./park-data";

/** Downtown Disney west of this longitude is West Downtown Disney (as Admin's place-map.js). */
const DOWNTOWN_WEST_OF_LNG = -117.9225;

/** A park data land name as the maps draw it. */
export function mapLand(land: string | undefined, lng?: number): string | undefined {
  if (!land || land === "Unknown") return undefined;
  if (/^downtown disney( district)?$/i.test(land)) {
    return lng != null && lng >= DOWNTOWN_WEST_OF_LNG ? "East Downtown Disney" : "West Downtown Disney";
  }
  if (/parking$/i.test(land)) return "Parking";
  if (/^grand californian hotel/i.test(land)) return "Disney's Grand Californian Hotel";
  return land;
}

interface LandItem { land?: string; parkDataId?: string; title: string }

/** The item's own land if it has one, else its park data entry's; in the maps' names. */
export function itemLand(item: LandItem, coords: CoordMaps | null): string | undefined {
  const coord = coords
    ? (item.parkDataId ? coords.byId[item.parkDataId] : undefined) ?? coords.byName[item.title.toLowerCase()]
    : undefined;
  return mapLand(item.land || coord?.land, coord?.longitude);
}
