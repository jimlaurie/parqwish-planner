// ==================== PARK ALERTS (data) ====================
// data/parkAlerts.json, written by the dland-wishes functions whenever an
// alert is found (changed park hours) or sent from Admin (a weather closure).
// Read live only, every few minutes while a page shows it: a deployed copy
// would be out of date by definition, so when the live file can't be read
// the source reports "failed" (Play › Park Data) and no banner shows.
// Which alerts apply to a day: @shared/park-alerts.

import { useEffect, useState } from "react";
import type { ParkAlertsFile } from "@shared/park-alerts";
import { fetchJson, LIVE_TIMEOUT_MS } from "./park-data";
import { reportSource } from "./data-sources";

const URL = "https://storage.googleapis.com/my-tour-guide-backend.firebasestorage.app/data/parkAlerts.json";
const REFRESH_MS = 5 * 60_000;

/** The live alerts file, or null when it can't be read. */
export async function fetchParkAlerts(now = Date.now()): Promise<ParkAlertsFile | null> {
  try {
    // The file is cached for a minute; the query changes each minute so a new alert isn't held back longer
    const data = await fetchJson(`${URL}?m=${Math.floor(now / 60_000)}`, { signal: AbortSignal.timeout(LIVE_TIMEOUT_MS) });
    if (!Array.isArray(data.alerts)) throw new Error("the file has no alerts list");
    reportSource({ key: "parkAlerts", kind: "live", asOf: typeof data.lastUpdated === "string" ? data.lastUpdated : null });
    return data as unknown as ParkAlertsFile;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error("[park-alerts] couldn't read the live alerts:", detail);
    reportSource({ key: "parkAlerts", kind: "failed", asOf: null, detail });
    return null;
  }
}

/** Every published alert, refreshed every few minutes; [] until loaded or when unreadable. */
export function useParkAlerts(): ParkAlertsFile["alerts"] {
  const [alerts, setAlerts] = useState<ParkAlertsFile["alerts"]>([]);
  useEffect(() => {
    let live = true;
    const load = () => fetchParkAlerts().then((f) => { if (live && f) setAlerts(f.alerts); });
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => { live = false; clearInterval(timer); };
  }, []);
  return alerts;
}
