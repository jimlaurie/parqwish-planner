// ==================== PARK ALERTS ====================
// An alert about a park on certain days: hours changed (found by the
// watchParkHours function) or sent from Admin (a weather closure, an early
// close). Published as data/parkAlerts.json; the apps show the ones for the
// day as a banner (the Planner's Plan page; Pal's Home from 1.4). Pure.
// docs/roadmap.md › Park Alerts. Mirror any change into parqwish-planner.

export type ParkAlertLevel = "info" | "important" | "urgent";

export interface ParkAlertHours {
  park: string;
  date: string;
  before: { opens: string | null; closes: string | null };
  after: { opens: string | null; closes: string | null };
}

export interface ParkAlert {
  id: string;
  kind: "hours" | "manual";
  resortId: string;
  /** Park keys it's about; empty means the whole resort. */
  parks: string[];
  /** YYYY-MM-DD days it covers. */
  dates: string[];
  level: ParkAlertLevel;
  title: string;
  body?: string;
  hours?: ParkAlertHours;
  createdAt: string;
  updatedAt: string;
  cancelledAt?: string;
}

export interface ParkAlertsFile {
  alerts: ParkAlert[];
  lastUpdated: string;
}

const LEVEL_ORDER: ParkAlertLevel[] = ["urgent", "important", "info"];

/** True for a usable alert (the file comes over the network). */
export function isParkAlert(x: unknown): x is ParkAlert {
  const a = x as ParkAlert;
  return !!a && typeof a.id === "string" && typeof a.title === "string" && typeof a.resortId === "string"
    && Array.isArray(a.dates) && LEVEL_ORDER.includes(a.level);
}

/** The alerts to show for one resort's day, most urgent first, newest first within a level. */
export function alertsForDay(alerts: readonly unknown[] | null | undefined, date: string, resortId: string): ParkAlert[] {
  return (alerts ?? [])
    .filter(isParkAlert)
    .filter((a) => !a.cancelledAt && a.resortId === resortId && a.dates.includes(date))
    .sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level) || b.createdAt.localeCompare(a.createdAt));
}
