// ==================== RIDE PATHS ====================
// Pure helpers both apps use to show a GPS trail sensibly through rides
// (docs/ride-paths-design.md). Inside show buildings the phone's fix wanders
// or vanishes, so a stay at a ride that came out noisy is drawn as the ride's
// own path from data/ridePaths.json (kept in Admin), and stretches on a
// vehicle (the parking tram, the Railroad, a drive home) don't count as
// walking. The recorded trail is never changed: this only decides what to
// draw and what to count. Pal: utils/trailDisplay.ts and TrailSheet; Planner:
// the Publish map and trail cards. Mirror any change into parqwish-planner.

// ==================== TYPES ====================

/** [latitude, longitude], for the maths here. */
export type LatLng = [number, number];

/** A point of a drawn path, as stored (Firestore can't hold arrays of arrays). */
export interface PathPoint {
  lat: number;
  lng: number;
}

/** One ride's path, drawn in Admin. At least one of queue and ride. */
export interface RidePath {
  /** Entrance → where you board. */
  queue?: PathPoint[];
  /** Board → get off (and out to the exit). None for a simulator. */
  ride?: PathPoint[];
  /** Typical ride (or show) time, minutes. */
  rideMinutes: number;
  /** Where the line came from, and whether someone has checked it on the map. */
  source?: "osm" | "traced" | "drawn";
  checked?: boolean;
  updatedAt?: string;
}

/** data/ridePaths.json: park key → ride id (as in rides.json) → path. */
export type RidePathsByPark = Record<string, Record<string, RidePath>>;

export interface TrailPoint {
  latitude: number;
  longitude: number;
  timestamp: number;
  /** Metres; 0 or missing = not reported. */
  accuracy?: number;
}

/** A point as drawn: from the recording, or put in from a ride's path. */
export interface ShownPoint extends TrailPoint {
  source?: "ride-path";
  /** "park/rideId" for a ride-path point. */
  rideKey?: string;
}

/** A stay at a ride that is drawn as the ride's path. */
export interface RideStretch {
  rideKey: string;
  park: string;
  rideId: string;
  /** First and last recorded points of the stay (ms). */
  from: number;
  to: number;
  /** How many recorded points it stands in for. */
  replacedPoints: number;
  /** Its first and last index in the cleaned trail (trailForDisplay's input after dropJumps). */
  startIndex: number;
  endIndex: number;
}

// ==================== TUNING ====================
// Start values from Aug 9, 2026's trail (design §3b); change with care,
// tests pin them.

/** A point this close to a ride's lines (m) is at that ride. */
export const ZONE_M = 35;
/** A stay shorter than this isn't a ride. */
export const MIN_STAY_MS = 3 * 60_000;
/** A fix worse than this (m) is poor. */
export const POOR_ACCURACY_M = 20;
/** A stay is noisy when at least this share of its points are poor... */
export const NOISY_SHARE = 0.25;
/** ...or it has a silence this long. */
export const NOISY_GAP_MS = 2 * 60_000;
/** A fix this poor (m) says nothing about where you were: it neither starts nor ends a stay. */
export const UNKNOWN_ACCURACY_M = 50;
/** A lone point this far (m) from both neighbours... */
export const JUMP_M = 60;
/** ...whose neighbours are this close (m) to each other is a jump. */
export const JUMP_NEIGHBOURS_M = 30;
/** Faster than this (mph) with good fixes is a vehicle, not walking. */
export const VEHICLE_MPH = 6;
/** "Good fixes" for the vehicle rule (m). */
export const VEHICLE_ACCURACY_M = 15;
/** Steps shorter than this (m) are standing-still wobble (as Pal's GeoTracker). */
export const MIN_WALKED_STEP_M = 10;

// ==================== GEOMETRY ====================

const EARTH_M = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function metresBetween(a: LatLng, b: LatLng): number {
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

const at = (p: TrailPoint): LatLng => [p.latitude, p.longitude];

/** Metres from p to the segment a–b (flat-earth: fine over a few hundred metres). */
function metresToSegment(p: LatLng, a: LatLng, b: LatLng): number {
  const kx = Math.cos(rad(p[0])) * 111_320;
  const ky = 110_540;
  const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky;
  const bx = (b[1] - p[1]) * kx, by = (b[0] - p[0]) * ky;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
  return Math.hypot(ax + t * dx, ay + t * dy);
}

/** Metres from p to the nearest point of a line (Infinity for no line). */
export function metresToLine(p: LatLng, line: LatLng[]): number {
  if (line.length === 1) return metresBetween(p, line[0]);
  let best = Infinity;
  for (let i = 1; i < line.length; i++) best = Math.min(best, metresToSegment(p, line[i - 1], line[i]));
  return best;
}

function lineLength(line: LatLng[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += metresBetween(line[i - 1], line[i]);
  return total;
}

// ==================== CLEANING ====================

const accuracyOf = (p: TrailPoint) => (p.accuracy && p.accuracy > 0 ? p.accuracy : 0);

/** The trail in time order. */
export function inTimeOrder<T extends TrailPoint>(points: readonly T[]): T[] {
  return [...points].sort((a, b) => a.timestamp - b.timestamp);
}

/** Drops lone points far from both neighbours while the neighbours agree (design §3b rule 4). Expects time order. */
export function dropJumps<T extends TrailPoint>(points: readonly T[]): T[] {
  if (points.length < 3) return [...points];
  const kept: T[] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = at(kept[kept.length - 1]), here = at(points[i]), next = at(points[i + 1]);
    const isJump = metresBetween(prev, here) > JUMP_M && metresBetween(here, next) > JUMP_M
      && metresBetween(prev, next) < JUMP_NEIGHBOURS_M;
    if (!isJump) kept.push(points[i]);
  }
  kept.push(points[points.length - 1]);
  return kept;
}

// ==================== FINDING RIDE STRETCHES ====================

interface Zone { rideKey: string; park: string; rideId: string; lines: LatLng[][]; path: RidePath }

/** A stored line as [lat, lng] pairs, skipping malformed points; [] when there's none. */
export function lineOf(points: readonly PathPoint[] | undefined): LatLng[] {
  if (!Array.isArray(points)) return [];
  return points.filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lng)).map((p) => [p.lat, p.lng]);
}

/** Every ride with a usable path, as a zone to test points against. */
export function rideZones(paths: RidePathsByPark | null | undefined): Zone[] {
  const zones: Zone[] = [];
  for (const [park, rides] of Object.entries(paths ?? {})) {
    if (!rides || typeof rides !== "object") continue;
    for (const [rideId, path] of Object.entries(rides)) {
      const lines = [lineOf(path?.queue), lineOf(path?.ride)].filter((l) => l.length > 0);
      if (lines.length && path.rideMinutes >= 0) zones.push({ rideKey: `${park}/${rideId}`, park, rideId, lines, path });
    }
  }
  return zones;
}

const zoneDistance = (p: TrailPoint, z: Zone) => Math.min(...z.lines.map((l) => metresToLine(at(p), l)));
const isUnknown = (p: TrailPoint) => accuracyOf(p) > UNKNOWN_ACCURACY_M;
/** In the zone, or close enough that the fix's own uncertainty reaches it. */
const inZone = (p: TrailPoint, z: Zone) => zoneDistance(p, z) <= ZONE_M + accuracyOf(p);

/** Index range [start, end] of the stay in zone z that starts at i, or null. Expects time order. */
function stayFrom(points: readonly TrailPoint[], i: number, z: Zone): [number, number] | null {
  if (isUnknown(points[i]) || zoneDistance(points[i], z) > ZONE_M) return null; // a stay starts with a sound fix in the zone
  let last = i;
  let outside = 0;
  for (let j = i + 1; j < points.length; j++) {
    if (isUnknown(points[j])) continue;
    if (inZone(points[j], z)) { last = j; outside = 0; continue; }
    if (++outside >= 2) break; // two sound fixes outside: you've left
  }
  return points[last].timestamp - points[i].timestamp >= MIN_STAY_MS ? [i, last] : null;
}

/** True when a stay's fixes are poor enough to redraw (design §3b rule 2). */
export function isNoisyStay(stay: readonly TrailPoint[]): boolean {
  if (stay.length < 2) return false;
  const poor = stay.filter((p) => accuracyOf(p) > POOR_ACCURACY_M).length;
  if (poor / stay.length >= NOISY_SHARE) return true;
  for (let i = 1; i < stay.length; i++) if (stay[i].timestamp - stay[i - 1].timestamp > NOISY_GAP_MS) return true;
  return dropJumps(stay).length < stay.length;
}

/** The longest stay starting at i across the zones, or null. */
function bestStayAt(points: readonly TrailPoint[], i: number, zones: Zone[]) {
  let best: { zone: Zone; range: [number, number] } | null = null;
  for (const zone of zones) {
    const range = stayFrom(points, i, zone);
    if (range && (!best || points[range[1]].timestamp > points[best.range[1]].timestamp)) best = { zone, range };
  }
  return best;
}

/** Every noisy stay at the zones' rides, in time order and not overlapping. */
function noisyStays(points: readonly TrailPoint[], zones: Zone[]): RideStretch[] {
  const stays: RideStretch[] = [];
  for (let i = 0; i < points.length; i++) {
    const best = bestStayAt(points, i, zones);
    if (!best) continue;
    const [s, e] = best.range;
    if (isNoisyStay(points.slice(s, e + 1))) {
      const { rideKey, park, rideId } = best.zone;
      stays.push({
        rideKey, park, rideId, from: points[s].timestamp, to: points[e].timestamp,
        replacedPoints: e - s + 1, startIndex: s, endIndex: e,
      });
    }
    i = e; // a clean stay is kept as recorded, and not looked at again
  }
  return stays;
}

/**
 * The stays to draw as ride paths: only rides ticked that day ("park/rideId"),
 * each at most once, at its stay that stands in for the most points. Any
 * ride's zone overlaps walkways and dining, so without a tick a stay is just
 * as likely a meal next door (Aug 9: 9 of 15 matches were wrong; design §3b).
 * `points` in time order.
 */
export function findRideStretches(
  points: readonly TrailPoint[],
  paths: RidePathsByPark | null | undefined,
  tickedRides: readonly string[],
): RideStretch[] {
  const ticked = new Set(tickedRides);
  const zones = rideZones(paths).filter((z) => ticked.has(z.rideKey));
  if (!zones.length || points.length < 2) return [];
  const best = new Map<string, RideStretch>();
  for (const stay of noisyStays(points, zones)) {
    const kept = best.get(stay.rideKey);
    const better = !kept || stay.replacedPoints > kept.replacedPoints
      || (stay.replacedPoints === kept.replacedPoints && stay.to - stay.from > kept.to - kept.from);
    if (better) best.set(stay.rideKey, stay);
  }
  return [...best.values()].sort((a, b) => a.from - b.from);
}

// ==================== DRAWING A STRETCH ====================

/** Points along a line from `from` to `to` (ms), each vertex timed by distance travelled. */
function timedLine(line: LatLng[], from: number, to: number, rideKey: string): ShownPoint[] {
  const total = lineLength(line);
  let done = 0;
  return line.map((v, k) => {
    if (k > 0) done += metresBetween(line[k - 1], v);
    const share = total > 0 ? done / total : k / Math.max(1, line.length - 1);
    return { latitude: v[0], longitude: v[1], timestamp: Math.round(from + share * (to - from)), source: "ride-path" as const, rideKey };
  });
}

/**
 * A stay drawn as the ride's path: the queue over the wait, the ride over its
 * last `rideMinutes` (shrunk to fit a short stay). A simulator walks the
 * queue, then stays where you board.
 */
export function ridePathPoints(path: RidePath, rideKey: string, from: number, to: number): ShownPoint[] {
  if (!(to >= from)) throw new Error("ridePathPoints: `to` must not be before `from`");
  const queue = lineOf(path.queue), rideLine = lineOf(path.ride);
  const span = to - from;
  const rideMs = Math.min(span * (queue.length ? 0.9 : 1), Math.max(0, path.rideMinutes) * 60_000);
  const boardAt = to - rideMs;
  const out: ShownPoint[] = [];
  if (queue.length) out.push(...timedLine(queue, from, boardAt, rideKey));
  if (rideLine.length) {
    const ride = timedLine(rideLine, boardAt, to, rideKey);
    const last = out[out.length - 1];
    const joins = last && last.latitude === ride[0].latitude && last.longitude === ride[0].longitude;
    out.push(...(joins ? ride.slice(1) : ride)); // the queue usually ends where the ride starts
  }
  else if (queue.length) {
    const end = queue[queue.length - 1];
    out.push({ latitude: end[0], longitude: end[1], timestamp: to, source: "ride-path", rideKey });
  }
  return out;
}

// ==================== THE TRAIL AS SHOWN ====================

export interface TrailForDisplay {
  points: ShownPoint[];
  stretches: RideStretch[];
}

/**
 * The trail to draw: in time order, jumps dropped, and (unless turned off)
 * each ticked ride's noisy stay replaced by that ride's path.
 */
export function trailForDisplay<T extends TrailPoint>(
  recorded: readonly T[],
  paths: RidePathsByPark | null | undefined,
  options: { useRidePaths?: boolean; tickedRides?: readonly string[] } = {},
): TrailForDisplay {
  // Rides are only redrawn when ticked that day (findRideStretches)
  const points = dropJumps(inTimeOrder(recorded));
  if (options.useRidePaths === false) return { points, stretches: [] };
  const stretches = findRideStretches(points, paths, options.tickedRides ?? []);
  if (!stretches.length) return { points, stretches };
  const zones = new Map(rideZones(paths).map((z) => [z.rideKey, z.path]));
  const shown: ShownPoint[] = [];
  let next = 0;
  for (const s of stretches) {
    shown.push(...points.slice(next, s.startIndex));
    shown.push(...ridePathPoints(zones.get(s.rideKey)!, s.rideKey, s.from, s.to));
    next = s.endIndex + 1;
  }
  shown.push(...points.slice(next));
  return { points: shown, stretches };
}

// ==================== TICKED RIDES ====================

/** What a ticked ride item needs to say which ride it was (a DayItem has these). */
export interface TickedItemLike {
  itemType?: string;
  completed?: boolean;
  parkDataId?: string;
  sourceId?: string;
  title?: string;
  park?: string;
}

/** Ride names compared loosely: case, ™/®, punctuation and "Star Wars:"-style prefixes don't matter. */
function nameKey(name: string): string {
  return name.toLowerCase().replace(/[™®]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

/** True when `long` ends with `short` as whole words, and `short` is at least two words ("Rise of the Resistance"). */
function endsWithWords(long: string, short: string): boolean {
  return short.includes(" ") && long.endsWith(` ${short}`);
}

/**
 * "park/rideId" for one ride item: from its catalog id ("disneyland__star-tours")
 * or else by name against rides.json (`rides`: park → id → { name }).
 */
export function rideKeyOf(item: TickedItemLike, rides?: Record<string, Record<string, { name?: string }>>): string | null {
  for (const id of [item.parkDataId, item.sourceId]) {
    const m = typeof id === "string" ? /^([a-z_]+)__(.+)$/.exec(id) : null;
    if (m) return `${m[1]}/${m[2]}`;
  }
  const title = item.title ? nameKey(item.title) : "";
  if (!title || !rides) return null;
  for (const [park, byId] of Object.entries(rides)) {
    if (item.park && item.park !== park) continue;
    for (const [rideId, r] of Object.entries(byId ?? {})) {
      const name = r?.name ? nameKey(r.name) : "";
      if (name && (name === title || endsWithWords(name, title) || endsWithWords(title, name))) return `${park}/${rideId}`;
    }
  }
  return null;
}

/** The rides ticked among a day's items, as "park/rideId" (no repeats). */
export function tickedRideKeys(items: readonly TickedItemLike[], rides?: Record<string, Record<string, { name?: string }>>): string[] {
  const keys = new Set<string>();
  for (const item of items) {
    if (item.itemType !== "ride" || !item.completed) continue;
    const key = rideKeyOf(item, rides);
    if (key) keys.add(key);
  }
  return [...keys];
}

// ==================== WALKING DISTANCE ====================

/** True for a step taken on a vehicle: fast, between two sound fixes (design §3b rule 3). */
export function isVehicleStep(a: TrailPoint, b: TrailPoint): boolean {
  const seconds = (b.timestamp - a.timestamp) / 1000;
  if (seconds <= 0) return false;
  const sound = accuracyOf(a) <= VEHICLE_ACCURACY_M && accuracyOf(b) <= VEHICLE_ACCURACY_M;
  return sound && (metresBetween(at(a), at(b)) / seconds) * 2.23694 > VEHICLE_MPH;
}

/**
 * Metres walked along a shown trail (time order): steps under
 * MIN_WALKED_STEP_M are wobble, ride-path points and vehicle steps don't count.
 */
export function walkingMetres(points: readonly ShownPoint[]): number {
  let total = 0;
  let anchor: ShownPoint | null = null;
  for (const p of points) {
    if (p.source === "ride-path") { anchor = null; continue; }
    if (!anchor) { anchor = p; continue; }
    const step = metresBetween(at(anchor), at(p));
    if (step < MIN_WALKED_STEP_M) continue;
    if (!isVehicleStep(anchor, p)) total += step;
    anchor = p;
  }
  return total;
}

// ==================== DRAWING A TRAIL IN PIECES ====================
// For a map that draws ride stretches differently (dashed): the recorded
// line in pieces, with each ride's path between them. Moved from the
// Planner's src/lib/trail-ride-paths.ts on 2 Dec 2026 so Pal draws the same.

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

function pathFor(paths: RidePathsByPark, rideKey: string): RidePath | undefined {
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
 * Metres walked on a recorded trail: jumps, standing-still wobble, vehicles
 * and ticked rides' stretches left out. `keep` limits it to some points (the
 * Planner keeps those inside the resort).
 */
export function trailWalkingMetres(
  recorded: readonly TrailPoint[],
  paths: RidePathsByPark | null | undefined,
  tickedRides: readonly string[],
  keep?: (p: TrailPoint) => boolean,
): number {
  const inScope = keep ? recorded.filter(keep) : recorded;
  return walkingMetres(trailForDisplay(inScope, paths, { tickedRides }).points);
}
