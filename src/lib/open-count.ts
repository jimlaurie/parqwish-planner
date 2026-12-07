// ==================== OPEN COUNT ====================
// An anonymous count of Planner opens, so we can tell whether anyone beyond
// the testers uses it. Once a park day, this browser tells the server "opened
// today" (and whether it's the first time it ever has); the server adds 1 to
// that day's totals and keeps nothing about the browser: no id, cookie, IP
// address or user agent (the server side is dland-wishes
// functions/plannerUsage.js). Described in the privacy policy's "Analytics".
//
// Not counted: anywhere but app.parqwish.com (localhost, the beta channel,
// previews, the Playwright checks); browsers asking not to be tracked (Global
// Privacy Control or Do Not Track); and a browser switched off with
// ?count=off (testers; ?count=on switches it back).

import { parkDate } from "@/lib/dates";

// ==================== CONSTANTS ====================

export const OPEN_COUNT_ENDPOINT = "https://us-central1-my-tour-guide-backend.cloudfunctions.net/countPlannerOpen";
export const OPEN_COUNT_HOST = "app.parqwish.com";
const LAST_DAY_KEY = "openCount.lastDay"; // the park day last counted
const COUNTED_KEY = "openCount.counted"; // "1" once this browser has ever been counted
const OFF_KEY = "openCount.off"; // "1" when switched off with ?count=off

// ==================== PURE ====================

export interface OpenCountState {
  host: string;
  today: string;
  lastDay: string | null;
  off: boolean;
  /** Global Privacy Control or Do Not Track is on. */
  doNotTrack: boolean;
}

export type OpenCountDecision = "count" | "notHere" | "doNotTrack" | "off" | "alreadyToday";

/** Whether this open is counted. */
export function openCountDecision(s: OpenCountState): OpenCountDecision {
  if (s.host !== OPEN_COUNT_HOST) return "notHere";
  if (s.doNotTrack) return "doNotTrack";
  if (s.off) return "off";
  if (s.lastDay === s.today) return "alreadyToday";
  return "count";
}

/** What ?count=off or ?count=on asks for, if either. */
export function countSwitch(search: string): "off" | "on" | null {
  const value = new URLSearchParams(search).get("count");
  return value === "off" || value === "on" ? value : null;
}

/** The request body: only whether this browser has been counted before. */
export function openCountBody(countedBefore: boolean): string {
  return JSON.stringify({ first: !countedBefore });
}

// ==================== BROWSER ====================

function doNotTrack(): boolean {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  return nav.globalPrivacyControl === true || nav.doNotTrack === "1";
}

/** Sends the beacon; true if the browser accepted it. */
function send(body: string): boolean {
  if (typeof navigator.sendBeacon === "function") {
    return navigator.sendBeacon(OPEN_COUNT_ENDPOINT, new Blob([body], { type: "text/plain" }));
  }
  fetch(OPEN_COUNT_ENDPOINT, { method: "POST", body, keepalive: true, mode: "no-cors" }).catch(() => {});
  return true;
}

/**
 * Counts this open if it should (once a park day). Never throws: a blocked
 * localStorage or a failed request only means this open isn't counted.
 */
export function countOpen(): OpenCountDecision {
  try {
    const sw = countSwitch(window.location.search);
    if (sw === "off") localStorage.setItem(OFF_KEY, "1");
    if (sw === "on") localStorage.removeItem(OFF_KEY);
    const today = parkDate();
    const decision = openCountDecision({
      host: window.location.hostname,
      today,
      lastDay: localStorage.getItem(LAST_DAY_KEY),
      off: localStorage.getItem(OFF_KEY) === "1",
      doNotTrack: doNotTrack(),
    });
    if (decision !== "count") return decision;
    if (send(openCountBody(localStorage.getItem(COUNTED_KEY) === "1"))) {
      localStorage.setItem(LAST_DAY_KEY, today);
      localStorage.setItem(COUNTED_KEY, "1");
    }
    return decision;
  } catch (error) {
    console.warn("[open-count] Not counted:", error);
    return "notHere";
  }
}
