// ==================== TRAILS THROUGH RIDES ====================
// How the Publish pages use ride paths (@shared/ride-paths, the same rules
// as Pal): a ride ticked that day whose stretch of the trail came out as
// GPS scribble is drawn along the ride's own path instead, and walking
// distance leaves out rides and vehicles (the tram, the Railroad, a drive
// home). The recorded points are never changed, so playback, point
// correction and sync still use them. Pure: no React, no storage.

import {
  findRideStretches, ridePathPoints, trailForDisplay, walkingMetres,
  type RidePathsByPark, type TrailPoint,
} from "@shared/ride-paths";
import { isWithinResort } from "./trail-geo";

const METRES_PER_MILE = 1609.344;

/** A ride stretch as drawn: the ride's path, joined to the recorded line on each side. */
export interface RideOverlay {
  rideKey: string;
  /** Recorded point before, the ride's path, recorded point after (each timed). */
  points: TrailPoint[];
}

export interface TrailAtRides<T extends TrailPoint> {
  /** The recorded line in pieces, with each ride stretch taken out. */
  segments: T[][];
  rides: RideOverlay[];
}

function pathFor(paths: RidePathsByPark, rideKey: string) {
  const [park, rideId] = rideKey.split("/");
  return paths[park]?.[rideId];
}

/**
 * One person's trail (time order) split around the ride stretches to redraw.
 * With no paths or no ticked rides it's one segment and no rides.
 */
export function splitTrailAtRides<T extends TrailPoint>(
  sorted: readonly T[],
  paths: RidePathsByPark | null | undefined,
  tickedRides: readonly string[],
): TrailAtRides<T> {
  if (!paths || tickedRides.length === 0) return { segments: [[...sorted]], rides: [] };
  const stretches = findRideStretches(sorted, paths, tickedRides);
  const segments: T[][] = [];
  const rides: RideOverlay[] = [];
  let next = 0;
  for (const s of stretches) {
    const path = pathFor(paths, s.rideKey);
    if (!path) continue;
    if (s.startIndex > next) segments.push(sorted.slice(next, s.startIndex));
    const before = sorted[s.startIndex - 1], after = sorted[s.endIndex + 1];
    const along = ridePathPoints(path, s.rideKey, s.from, s.to);
    rides.push({ rideKey: s.rideKey, points: [...(before ? [before] : []), ...along, ...(after ? [after] : [])] });
    next = s.endIndex + 1;
  }
  if (next < sorted.length) segments.push(sorted.slice(next));
  return { segments, rides };
}

/**
 * Miles walked: inside the resort only (unless `boundToResort` is false),
 * standing-still wobble, vehicles and ticked rides' stretches left out.
 */
export function walkingMiles(
  points: readonly TrailPoint[],
  paths: RidePathsByPark | null | undefined,
  tickedRides: readonly string[],
  opts: { boundToResort?: boolean } = {},
): number {
  const inScope = opts.boundToResort === false ? points : points.filter((p) => isWithinResort(p.latitude, p.longitude));
  const { points: shown } = trailForDisplay(inScope, paths, { tickedRides });
  return walkingMetres(shown) / METRES_PER_MILE;
}
