// ==================== START-UP STAMPS ====================
// What start-up sync's downloads saw of each trip's records: the cloud's
// updatedAt / deletedAt per record, and which (kind, trip) downloads worked.
// Two uses:
//  - Upload at start-up only what the cloud lacks or has older
//    (shouldPushAtStartup, the rule shared with Pal); nothing for a download
//    that failed. Re-uploading every record took 13 s of a 27 s start-up for
//    an account with 9 trips (752 uploads each load, 1 Dec 2026).
//  - The live listeners' first snapshot skips a record the download has just
//    handled (same updatedAt), so nothing is decrypted twice: the trip
//    listeners through StartupStamps, the account catalog's (wishes, packing
//    items, Trip Users) through sameAsPulled.
// Pure: no Firestore or Dexie here.

import { shouldPushAtStartup, type RemoteStamp } from "@shared/sync-helpers";

export type StampKind =
  | "trip" | "selection" | "wishMirror" | "dayItem" | "packingSelection"
  | "packingMirror" | "completion" | "trail" | "photo";

interface RemoteDoc { id?: string; updatedAt?: string; deletedAt?: string }

export class StartupStamps {
  private stamps = new Map<string, RemoteStamp>();
  private pulled = new Set<string>();

  /** Notes one record a download read. */
  record(kind: StampKind, tripId: string, remote: RemoteDoc): void {
    if (!remote?.id) return;
    this.stamps.set(`${kind}|${tripId}|${remote.id}`, { updatedAt: remote.updatedAt, deletedAt: remote.deletedAt });
  }

  /** Notes that a (kind, trip) download finished. */
  markPulled(kind: StampKind, tripId: string): void {
    this.pulled.add(`${kind}|${tripId}`);
  }

  /** True when the local copy should be uploaded at start-up (never after a failed download). */
  shouldPush(kind: StampKind, tripId: string, id: string, localUpdatedAt: number | string | undefined | null): boolean {
    if (!this.pulled.has(`${kind}|${tripId}`)) return false;
    return shouldPushAtStartup(localUpdatedAt, this.stamps.get(`${kind}|${tripId}|${id}`));
  }

  /** True when a listener's copy is the one the download already handled. */
  alreadySeen(kind: StampKind, tripId: string, remote: RemoteDoc): boolean {
    if (!remote?.id) return false;
    const seen = this.stamps.get(`${kind}|${tripId}|${remote.id}`);
    return !!seen && seen.updatedAt === remote.updatedAt && seen.deletedAt === remote.deletedAt;
  }
}

/**
 * True when a catalog listener's copy is the one start-up's download read
 * (same updatedAt and deletedAt), so it was handled there. `pulled` is the
 * download's stamps by record id; pass it only for a download that finished.
 */
export function sameAsPulled(pulled: ReadonlyMap<string, RemoteStamp> | undefined, remote: RemoteDoc): boolean {
  if (!pulled || !remote?.id) return false;
  const seen = pulled.get(remote.id);
  return !!seen && seen.updatedAt === remote.updatedAt && seen.deletedAt === remote.deletedAt;
}
