// ==================== RIDE PATHS (data) ====================
// Each ride's queue and ride line, kept in the dland-wishes Admin (Ride
// Paths tab) and published as data/ridePaths.json. Read live from Storage,
// since paths are still being corrected; the deploy's copy stands in when
// that fails, and reports itself as a fallback (data-sources.ts). The maths
// lives in @shared/ride-paths; how trails use it, in trail-ride-paths.ts.

import { useEffect, useState } from "react";
import type { RidePathsByPark } from "@shared/ride-paths";
import { fetchJson, liveUrl, LIVE_TIMEOUT_MS } from "./park-data";
import { reportSource } from "./data-sources";

const FILE = "ridePaths.json";

let inFlight: Promise<RidePathsByPark | null> | null = null;
let loaded: RidePathsByPark | null | undefined;

const asOf = (data: Record<string, unknown>) => (typeof data.lastUpdated === "string" ? data.lastUpdated : null);
const looksRight = (data: Record<string, unknown>) =>
  Object.values(data).some((v) => v && typeof v === "object" && !Array.isArray(v));

/** Live copy, else the deployed one; null when neither can be read (trails then draw as recorded). */
async function loadRidePaths(): Promise<RidePathsByPark | null> {
  let detail = "";
  try {
    const data = await fetchJson(liveUrl(FILE), { signal: AbortSignal.timeout(LIVE_TIMEOUT_MS) });
    if (looksRight(data)) {
      reportSource({ key: "ridePaths", kind: "live", asOf: asOf(data) });
      return data as RidePathsByPark;
    }
    detail = "the live copy looked wrong";
  } catch (err) {
    detail = `the live copy couldn't be reached: ${err instanceof Error ? err.message : String(err)}`;
  }
  try {
    const data = await fetchJson(`/data/${FILE}`);
    console.warn(`[ride-paths] using the deployed copy: ${detail}`);
    reportSource({ key: "ridePaths", kind: "deployed", asOf: asOf(data), detail });
    return data as RidePathsByPark;
  } catch (err) {
    console.error("[ride-paths] no ride paths:", err);
    reportSource({ key: "ridePaths", kind: "failed", asOf: null, detail: `${detail}; no deployed copy either` });
    return null;
  }
}

/** The ride paths, loaded once per page load. */
export function getRidePaths(): Promise<RidePathsByPark | null> {
  if (loaded !== undefined) return Promise.resolve(loaded);
  inFlight ??= loadRidePaths().then((d) => { loaded = d; return d; }).finally(() => { inFlight = null; });
  return inFlight;
}

/** The ride paths for a component: null until loaded (or when none could be read). */
export function useRidePaths(): RidePathsByPark | null {
  const [paths, setPaths] = useState<RidePathsByPark | null>(loaded ?? null);
  useEffect(() => {
    let live = true;
    getRidePaths().then((d) => { if (live) setPaths(d); });
    return () => { live = false; };
  }, []);
  return paths;
}
