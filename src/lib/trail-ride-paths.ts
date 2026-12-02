// ==================== TRAILS THROUGH RIDES ====================
// How the Publish pages use ride paths (@shared/ride-paths, the same rules
// as Pal): a ride ticked that day whose stretch of the trail came out as
// GPS scribble is drawn along the ride's own path instead, and walking
// distance leaves out rides and vehicles (the tram, the Railroad, a drive
// home). The recorded points are never changed, so playback, point
// correction and sync still use them. Pure: no React, no storage.
// splitTrailAtRides lives in @shared/ride-paths since 2 Dec 2026, so Pal's
// trail sheet draws the same pieces.

import { trailWalkingMetres, type RidePathsByPark, type TrailPoint } from "@shared/ride-paths";
import { isWithinResort } from "./trail-geo";

export { splitTrailAtRides, type RideOverlay, type TrailAtRides } from "@shared/ride-paths";

const METRES_PER_MILE = 1609.344;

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
  const keep = opts.boundToResort === false ? undefined : (p: TrailPoint) => isWithinResort(p.latitude, p.longitude);
  return trailWalkingMetres(points, paths, tickedRides, keep) / METRES_PER_MILE;
}
