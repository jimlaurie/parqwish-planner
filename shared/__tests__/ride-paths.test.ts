import {
  dropJumps, findRideStretches, isVehicleStep, metresBetween, rideZones, ridePathPoints,
  rideKeyOf, splitTrailAtRides, tickedRideKeys, trailForDisplay, trailWalkingMetres, walkingMetres, type LatLng, type PathPoint, type RidePathsByPark, type TrailPoint,
} from "../ride-paths";

// A made-up ride near Tomorrowland: a 100 m queue going north, then a 200 m ride east.
const QUEUE: LatLng[] = [[33.8110, -117.9180], [33.8119, -117.9180]];
const RIDE: LatLng[] = [[33.8119, -117.9180], [33.8119, -117.91584]];
const stored = (line: LatLng[]): PathPoint[] => line.map(([lat, lng]) => ({ lat, lng }));
const PATHS: RidePathsByPark = { disneyland: { "test-ride": { queue: stored(QUEUE), ride: stored(RIDE), rideMinutes: 4 } } };
const TICKED = ["disneyland/test-ride"];
const T0 = Date.UTC(2026, 7, 9, 18, 0, 0);
const M_PER_DEG_LAT = 111_000;

/** n points every `everyS` seconds from `start`, moving north by `stepM` metres each. */
function walk(start: LatLng, n: number, opts: { t0: number; everyS?: number; stepM?: number; accuracy?: number }): TrailPoint[] {
  const { t0, everyS = 10, stepM = 12, accuracy = 4 } = opts;
  return Array.from({ length: n }, (_, i) => ({
    latitude: start[0] + (i * stepM) / M_PER_DEG_LAT, longitude: start[1], timestamp: t0 + i * everyS * 1000, accuracy,
  }));
}

/** n points wandering ±20 m round `centre` every `everyS` seconds, with poor fixes. */
function wander(centre: LatLng, n: number, t0: number, accuracy = 40, everyS = 30): TrailPoint[] {
  return Array.from({ length: n }, (_, i) => ({
    latitude: centre[0] + ((i % 2 ? 1 : -1) * 20) / M_PER_DEG_LAT, longitude: centre[1], timestamp: t0 + i * everyS * 1000, accuracy,
  }));
}

/** Walk up to the queue, a stay at the ride, walk away south. */
function dayAtRide(stay: TrailPoint[]): TrailPoint[] {
  const before = walk([33.8100, -117.9180], 8, { t0: T0 - 80_000, stepM: 12 }); // ends ~10 m short of the queue
  const lastT = stay[stay.length - 1].timestamp;
  const after = walk([33.8105, -117.9180], 6, { t0: lastT + 10_000, stepM: -12 }).map((p, i) => ({ ...p, latitude: 33.8105 - (i * 12) / M_PER_DEG_LAT }));
  return [...before, ...stay, ...after];
}

describe("dropJumps", () => {
  test("drops a lone spike whose neighbours agree, keeps a real corner", () => {
    const pts = walk([33.81, -117.918], 5, { t0: T0 });
    const spike = { ...pts[2], latitude: pts[2].latitude + 0.001 }; // ~110 m off
    expect(dropJumps([pts[0], pts[1], spike, pts[2], pts[3]])).toHaveLength(4);
    expect(dropJumps(pts)).toHaveLength(5);
  });
});

describe("rideZones", () => {
  test("skips rides with no usable lines and junk entries", () => {
    const zones = rideZones({ disneyland: { a: { rideMinutes: 3 }, b: { ride: stored(RIDE), rideMinutes: 3 }, c: { queue: [{ lat: NaN, lng: 1 }], rideMinutes: 3 } }, junk: null as never });
    expect(zones.map((z) => z.rideKey)).toEqual(["disneyland/b"]);
    expect(rideZones(null)).toEqual([]);
  });
});

describe("findRideStretches", () => {
  test("finds a noisy 10-minute stay at the ride", () => {
    const stay = wander([33.8114, -117.9180], 21, T0 + 20_000); // 10 minutes
    const found = findRideStretches(dayAtRide(stay), PATHS, TICKED);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ rideKey: "disneyland/test-ride", park: "disneyland", rideId: "test-ride" });
    expect(found[0].to - found[0].from).toBeGreaterThanOrEqual(10 * 60_000);
  });

  test("leaves a clean stay as recorded", () => {
    const stay = wander([33.8114, -117.9180], 21, T0 + 20_000, 4);
    expect(findRideStretches(dayAtRide(stay), PATHS, TICKED)).toEqual([]);
  });

  test("ignores a noisy stay under three minutes", () => {
    const stay = wander([33.8114, -117.9180], 5, T0 + 20_000); // 2 minutes
    expect(findRideStretches(dayAtRide(stay), PATHS, TICKED)).toEqual([]);
  });

  test("a wild fix far away doesn't end the stay", () => {
    const stay = wander([33.8114, -117.9180], 21, T0 + 20_000);
    stay[10] = { ...stay[10], latitude: 33.8150, accuracy: 2000 };
    const found = findRideStretches(dayAtRide(stay), PATHS, TICKED);
    expect(found).toHaveLength(1);
    expect(found[0].to - found[0].from).toBeGreaterThanOrEqual(10 * 60_000);
  });

  test("only a ride ticked that day is matched", () => {
    const twin: RidePathsByPark = { disneyland: { a: { queue: stored(QUEUE), rideMinutes: 4 }, b: { queue: stored(QUEUE), rideMinutes: 4 } } };
    const trail = dayAtRide(wander([33.8114, -117.9180], 21, T0 + 20_000));
    expect(findRideStretches(trail, twin, [])).toEqual([]);
    expect(findRideStretches(trail, twin, ["disneyland/b"]).map((s) => s.rideKey)).toEqual(["disneyland/b"]);
  });

  test("one tick, one ride: the stay standing in for the most points", () => {
    const first = wander([33.8114, -117.9180], 9, T0 + 20_000); // 4 minutes
    const away = walk([33.8100, -117.9180], 6, { t0: T0 + 20_000 + 9 * 30_000, stepM: -12 });
    const second = wander([33.8114, -117.9180], 21, T0 + 30 * 60_000); // 10 minutes
    const found = findRideStretches([...first, ...away, ...second], PATHS, TICKED);
    expect(found).toHaveLength(1);
    expect(found[0].from).toBe(second[0].timestamp);
  });
});

describe("ridePathPoints", () => {
  test("queue over the wait, the ride over its last minutes", () => {
    const pts = ridePathPoints(PATHS.disneyland["test-ride"], "disneyland/test-ride", T0, T0 + 20 * 60_000);
    expect(pts.every((p) => p.source === "ride-path")).toBe(true);
    expect(pts[0].timestamp).toBe(T0);
    expect(pts[pts.length - 1].timestamp).toBe(T0 + 20 * 60_000);
    const boarding = pts.find((p, i) => i > 0 && p.longitude !== pts[0].longitude);
    expect(boarding).toBeDefined();
    expect(pts).toHaveLength(3); // the shared queue-end/ride-start point once
    expect(pts[1].timestamp).toBe(T0 + 16 * 60_000); // you board 4 minutes before the end
  });

  test("a simulator walks the queue, then stays where you board", () => {
    const pts = ridePathPoints({ queue: stored(QUEUE), rideMinutes: 5 }, "k", T0, T0 + 15 * 60_000);
    expect(pts.map((p) => [p.latitude, p.longitude])).toEqual([QUEUE[0], QUEUE[1], QUEUE[1]]);
    expect(pts[1].timestamp).toBe(T0 + 10 * 60_000);
  });

  test("a stay shorter than the ride time still fits", () => {
    const pts = ridePathPoints(PATHS.disneyland["test-ride"], "k", T0, T0 + 2 * 60_000);
    expect(pts.map((p) => p.timestamp)).toEqual([...pts.map((p) => p.timestamp)].sort((a, b) => a - b));
    expect(pts[pts.length - 1].timestamp).toBe(T0 + 2 * 60_000);
  });

  test("refuses an end before the start", () => {
    expect(() => ridePathPoints({ queue: stored(QUEUE), rideMinutes: 1 }, "k", T0, T0 - 1)).toThrow();
  });
});

describe("trailForDisplay", () => {
  const trail = dayAtRide(wander([33.8114, -117.9180], 21, T0 + 20_000));

  test("swaps the stay for the ride's path, in time order", () => {
    const { points, stretches } = trailForDisplay(trail, PATHS, { tickedRides: TICKED });
    expect(stretches).toHaveLength(1);
    expect(points.filter((p) => p.source === "ride-path")).toHaveLength(3);
    expect(points.length).toBe(trail.length - stretches[0].replacedPoints + 3);
    const times = points.map((p) => p.timestamp);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  test("can be turned off, and leaves the recording alone", () => {
    const copy = JSON.stringify(trail);
    expect(trailForDisplay(trail, PATHS, { useRidePaths: false, tickedRides: TICKED }).stretches).toEqual([]);
    trailForDisplay(trail, PATHS, { tickedRides: TICKED });
    expect(JSON.stringify(trail)).toBe(copy);
  });
});

describe("walking distance", () => {
  test("counts walking, not wobble", () => {
    const pts = walk([33.81, -117.918], 11, { t0: T0, stepM: 12 }); // 120 m at 1.2 m/s
    expect(walkingMetres(pts)).toBeCloseTo(120, -1);
    expect(walkingMetres(walk([33.81, -117.918], 11, { t0: T0, stepM: 2 }))).toBeLessThan(25);
  });

  test("leaves out a vehicle and the ride's path", () => {
    const tram = walk([33.81, -117.918], 11, { t0: T0, everyS: 4, stepM: 25 }); // ~14 mph
    expect(isVehicleStep(tram[0], tram[1])).toBe(true);
    expect(walkingMetres(tram)).toBe(0);
    const { points } = trailForDisplay(dayAtRide(wander([33.8114, -117.9180], 21, T0 + 20_000)), PATHS, { tickedRides: TICKED });
    const ridePath = metresBetween(QUEUE[0], QUEUE[1]) + metresBetween(RIDE[0], RIDE[1]);
    expect(walkingMetres(points)).toBeLessThan(200 + ridePath / 2);
  });

  test("a fast step between poor fixes is not a vehicle", () => {
    const [a, b] = walk([33.81, -117.918], 2, { t0: T0, everyS: 4, stepM: 25, accuracy: 30 });
    expect(isVehicleStep(a, b)).toBe(false);
  });
});

describe("ticked rides", () => {
  const rides = { disneyland: { "rise-of-the-resistance": { name: "Star Wars: Rise of the Resistance" }, "indiana-jones": { name: "Indiana Jones™ Adventure" } } };

  test("reads the catalog id, else matches the name", () => {
    expect(rideKeyOf({ parkDataId: "disneyland__star-tours" })).toBe("disneyland/star-tours");
    expect(rideKeyOf({ title: "Rise Of The Resistance", park: "disneyland" }, rides)).toBe("disneyland/rise-of-the-resistance");
    expect(rideKeyOf({ title: "Indiana Jones Adventure" }, rides)).toBe("disneyland/indiana-jones");
    expect(rideKeyOf({ title: "Resistance" }, rides)).toBeNull();
  });

  test("only completed rides, once each", () => {
    const items = [
      { itemType: "ride", completed: true, sourceId: "disneyland__star-tours" },
      { itemType: "ride", completed: true, parkDataId: "disneyland__star-tours" },
      { itemType: "ride", completed: false, sourceId: "disneyland__matterhorn" },
      { itemType: "dining", completed: true, sourceId: "disneyland__cafe-orleans" },
    ];
    expect(tickedRideKeys(items)).toEqual(["disneyland/star-tours"]);
  });
});

describe("splitTrailAtRides", () => {
  const trail = dayAtRide(wander([33.8114, -117.9180], 21, T0 + 20_000));

  test("takes the stay out and joins the ride's path to the line on each side", () => {
    const { segments, rides } = splitTrailAtRides(trail, PATHS, TICKED);
    expect(segments).toHaveLength(2);
    expect(rides).toHaveLength(1);
    expect(rides[0].rideKey).toBe("disneyland/test-ride");
    const ride = rides[0].points;
    expect(ride[0]).toBe(segments[0][segments[0].length - 1]);
    expect(ride[ride.length - 1]).toBe(segments[1][0]);
    const kept = segments.flat().length;
    expect(kept).toBeLessThan(trail.length);
  });

  test("is one segment with no paths or no ticks", () => {
    expect(splitTrailAtRides(trail, null, TICKED)).toEqual({ segments: [trail], rides: [] });
    expect(splitTrailAtRides(trail, PATHS, [])).toEqual({ segments: [trail], rides: [] });
  });
});

describe("trailWalkingMetres", () => {
  const trail = dayAtRide(wander([33.8114, -117.9180], 21, T0 + 20_000));

  test("counts less once a ticked ride's scribble is left out", () => {
    const raw = trailWalkingMetres(trail, PATHS, []);
    const withRide = trailWalkingMetres(trail, PATHS, TICKED);
    expect(withRide).toBeLessThan(raw);
    expect(withRide).toBeGreaterThan(100);
  });

  test("keep limits it to some points", () => {
    expect(trailWalkingMetres(trail, PATHS, TICKED, () => false)).toBe(0);
  });
});
