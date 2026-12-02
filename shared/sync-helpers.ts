// ==================== SHARED SYNC HELPERS ====================
// Pure utility functions used by both mobile and PWA sync-translate layers.
// No platform dependencies (no Dexie, no AsyncStorage, no expo-file-system).

import { PARK_NAME_TO_KEY, PARK_KEY_TO_NAME } from "./constants/parks";
import type { SyncPayload } from "./types/sync";

// ==================== CONSTANTS ====================

export const DEFAULT_PRIORITY = "C";
export const DEFAULT_DURATION_RIDE = 60;
export const DEFAULT_DURATION_SHOW = 30;
export const DEFAULT_DURATION_DINING = 60;
export const DEFAULT_TRAVEL_TIME = 10;

// ==================== PARK KEY HELPERS ====================

/**
 * Normalize a park name or key to a canonical park key.
 * Accepts display names ("Disneyland Park"), keys ("disneyland"), or unknown strings.
 */
export function normalizeParkKey(parkName?: string): string {
  if (!parkName) return "disneyland";
  // Already a known key?
  if (parkName in PARK_KEY_TO_NAME) return parkName;
  // Known display name?
  if (parkName in PARK_NAME_TO_KEY) return PARK_NAME_TO_KEY[parkName];
  // Fallback: lowercase with spaces stripped
  return parkName.toLowerCase().replace(/\s+/g, "");
}

/**
 * Convert a park key back to a display name.
 */
export function parkKeyToDisplayName(key: string): string {
  return PARK_KEY_TO_NAME[key] || key;
}

// ==================== ID GENERATION ====================

/**
 * Generate a unique ID for sync-imported items.
 * Format: `{prefix}_sync_{timestamp}_{random6}`
 */
export function generateSyncId(prefix: string, now?: number): string {
  const ts = now ?? Date.now();
  return `${prefix}_sync_${ts}_${Math.random().toString(36).slice(2, 8)}`;
}

// ==================== TAG → CATEGORY MAPPING ====================

/**
 * Determine which sync category a wish belongs to based on its tags.
 * Returns the first matching category, or "wishes" as fallback.
 */
export function wishTagToSyncCategory(
  tags?: string[]
): "rides" | "shows" | "dining" | "wishes" {
  if (!tags) return "wishes";
  if (tags.includes("rides")) return "rides";
  if (tags.includes("shows")) return "shows";
  if (tags.includes("eats")) return "dining";
  return "wishes";
}

// ==================== DINING TYPE NORMALIZATION ====================

const VALID_DINING_TYPES = new Set(["reservation", "walk-up", "mobile-order"]);

/**
 * Normalize a dining type string to one of the valid wire values.
 * Handles mobile's "diningType" field, underscore/space variants, and various casing.
 */
export function normalizeDiningType(
  type?: string
): "reservation" | "walk-up" | "mobile-order" {
  if (!type) return "walk-up";
  // Normalise separators and case, then check exact match first
  const lower = type.toLowerCase();
  if (VALID_DINING_TYPES.has(lower))
    return lower as "reservation" | "walk-up" | "mobile-order";
  // Collapse underscores/spaces to hyphens for fuzzy match
  const hyphenated = lower.replace(/[\s_]+/g, "-");
  if (VALID_DINING_TYPES.has(hyphenated))
    return hyphenated as "reservation" | "walk-up" | "mobile-order";
  // Substring match for common aliases
  if (lower.includes("reserv")) return "reservation";
  if (lower.includes("mobile") || lower.includes("order")) return "mobile-order";
  return "walk-up";
}

// ==================== TIMESTAMP HELPERS ====================

/**
 * Normalizes a local record's updatedAt (epoch-ms number, from Timestamped)
 * into an ISO-8601 string comparable against a synced Firestore envelope's
 * own updatedAt (SyncedWishDoc.updatedAt, always a string) for last-write-wins
 * checks. Returns "" for a missing/falsy input so `remote.updatedAt > ""` is
 * always true (any real remote timestamp wins over "no local record yet").
 */
export function localUpdatedAtISO(updatedAt: number | string | undefined | null): string {
  return updatedAt ? new Date(updatedAt).toISOString() : "";
}

// ==================== STARTUP PUSH ====================
// Both apps used to re-upload everything they had when sync started. The
// cloud's timestamp is when a copy was last pushed, so the re-upload made
// every local copy the newest: an old copy wrote over newer edits made on
// another device and brought back deletions (Pal until 25 Oct 2026, the
// Planner until 30 Oct 2026). Push only what the cloud lacks or has older.

/** What the cloud has for one document: when it was written, and whether it's a deletion. */
export interface RemoteStamp {
  updatedAt?: string;   // ISO
  deletedAt?: string;   // ISO, set on a tombstone
}

/**
 * Whether startup should push this local copy: yes when the cloud has none,
 * or an older one; never over a deletion (the pull removes it here instead).
 */
export function shouldPushAtStartup(localUpdatedAt: number | string | undefined | null, remote: RemoteStamp | undefined): boolean {
  if (!remote) return true;
  if (remote.deletedAt) return false;
  const local = localUpdatedAtISO(localUpdatedAt);
  // eslint-disable-next-line no-restricted-syntax -- the one place this comparison belongs
  return !!local && (!remote.updatedAt || local > remote.updatedAt);
}

// ==================== REMOTE APPLY ====================
// The other half: a pulled copy carries the edit's own updatedAt, which is
// always before the cloud's push stamp, so "remote is newer" stayed true
// forever and every pull and listener start rewrote the same items (Pal
// until 30 Oct 2026; the Planner rewrote 65 wishes on each load). A copy
// that would change nothing is skipped.

/** Whether merging `incoming` over `local` ({ ...local, ...incoming }) would change any field. */
export function wouldChange(local: object, incoming: object): boolean {
  const before = local as Record<string, unknown>;
  const after = incoming as Record<string, unknown>;
  return Object.keys(after).some((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
}

/**
 * Whether to apply a pulled copy: there's no local one, or the cloud's is
 * newer (`remoteUpdatedAt`, the document's ISO stamp) and differs from it.
 */
export function shouldApplyRemote(
  local: { updatedAt?: number | string } | undefined,
  remoteUpdatedAt: string | undefined,
  incoming: object,
): boolean {
  if (!local) return true;
  if (!remoteUpdatedAt || remoteUpdatedAt <= localUpdatedAtISO(local.updatedAt)) return false;
  return wouldChange(local, incoming);
}

// ==================== TRIP MIRRORS ====================
// A trip's mirror of a catalog wish or packing item is a copy of it, pushed
// whenever a selection of it is, with whatever copy that device had. Its
// document stamp is the push time, so a device holding an old copy could
// push a mirror later than the item's real edit, and the mirror then won:
// every Planner load wrote the catalog's 28 Nov copy of a wish and then the
// mirror's August one over it (2 Dec 2026). A mirror never takes an item
// back to an older edit of itself.

/**
 * True when `incoming` is an older edit than `local`, by the items' own
 * updatedAt (ms or ISO); false when either has none.
 */
export function isOlderEdit(
  incoming: { updatedAt?: number | string } | undefined,
  local: { updatedAt?: number | string } | undefined,
): boolean {
  const theirs = localUpdatedAtISO(incoming?.updatedAt);
  const mine = localUpdatedAtISO(local?.updatedAt);
  return !!theirs && !!mine && theirs < mine;
}

// ==================== PAYLOAD FACTORY ====================

/**
 * Create an empty SyncPayload with all arrays initialized.
 */
export function emptyPayload(): SyncPayload {
  return {
    rides: [],
    shows: [],
    dining: [],
    wishes: [],
    outfits: [],
    equipment: [],
    sundries: [],
    shopping: [],
    places: [],
    photos: [],
  };
}
