// ==================== ENSEMBLES ====================
// An ensemble is a reusable set of catalog items ("Day 1 Park Outfit"), kept
// for the account rather than a trip. Both apps build them (Pal since 2.0)
// and Cloud Sync carries them in users/{uid}/ensembles, encrypted: the latest
// edit wins, and a delete is a tombstone that nothing pushes over. A delete
// made offline waits in the app ("pending") so the next download can't bring
// the ensemble back. Pure: the Planner's src/lib/ensemble-cloud.ts and Pal's
// utils/EnsembleManager.ts and WishSyncManager do the reading and writing.

import { localUpdatedAtISO, shouldPushAtStartup, type RemoteStamp } from "./sync-helpers";
import type { Ensemble } from "./types/packing";

export const ENSEMBLES_COLLECTION = "ensembles";

/** A cover photo longer than this stays on the device: a Firestore document holds 1 MB. */
const MAX_COVER_CHARS = 200_000;

const DEFAULT_OWNER = "user_primary";

/** What the form fills in. */
export interface EnsembleFields {
  name: string;
  description?: string;
  itemIds: readonly string[];
}

/** Ensembles deleted here whose tombstone isn't in the cloud yet: id → when (Unix ms). */
export type PendingEnsembleDeletes = Record<string, number>;

// ==================== BUILDING ====================

/** Why the form can't be saved yet, or null. */
export function ensembleProblem(fields: EnsembleFields): string | null {
  if (!fields.name.trim()) return "Give the ensemble a name.";
  if (fields.itemIds.length === 0) return "Pick at least one item.";
  return null;
}

function cleanFields(fields: EnsembleFields): Pick<Ensemble, "name" | "description" | "itemIds"> {
  return { name: fields.name.trim(), description: fields.description?.trim() || undefined, itemIds: [...new Set(fields.itemIds)] };
}

export function newEnsemble(fields: EnsembleFields, userId: string, now: number, random: () => number = Math.random): Ensemble {
  const id = `ensemble_${now}_${random().toString(36).slice(2, 8)}`;
  return { id, ...cleanFields(fields), userId: userId || DEFAULT_OWNER, createdAt: now, updatedAt: now };
}

/** The ensemble with these changes, always newer than it was (a clock set back can't make an edit look old). */
export function editEnsemble(ensemble: Ensemble, changes: Partial<EnsembleFields>, now: number): Ensemble {
  const fields = cleanFields({ name: ensemble.name, description: ensemble.description, itemIds: ensemble.itemIds, ...changes });
  return { ...ensemble, ...fields, updatedAt: Math.max(now, ensemble.updatedAt + 1) };
}

/** Its items, in its order; one deleted from the catalog is left out. */
export function ensembleItems<T extends { id: string }>(ensemble: Pick<Ensemble, "itemIds">, items: ReadonlyMap<string, T>): T[] {
  return ensemble.itemIds.flatMap((id) => { const item = items.get(id); return item ? [item] : []; });
}

/** A removed Trip User's ensembles, handed to the primary Trip User. */
export function reassignEnsembles(ensembles: readonly Ensemble[], removedUserId: string, now: number): Ensemble[] {
  return ensembles.filter((e) => e.userId === removedUserId)
    .map((e) => ({ ...e, userId: DEFAULT_OWNER, updatedAt: Math.max(now, e.updatedAt + 1) }));
}

// ==================== CLOUD SYNC ====================

export function ensembleForCloud(ensemble: Ensemble): Ensemble {
  const { coverPhoto, ...rest } = ensemble;
  return coverPhoto && coverPhoto.length <= MAX_COVER_CHARS ? { ...rest, coverPhoto } : rest;
}

/** A decrypted copy as an ensemble; null when it isn't one. */
function readEnsemble(raw: unknown): Ensemble | null {
  const e = raw as Partial<Ensemble> | null;
  if (!e || typeof e !== "object" || typeof e.id !== "string" || !e.id || typeof e.name !== "string") return null;
  if (!Array.isArray(e.itemIds) || typeof e.updatedAt !== "number") return null;
  return { ...e, itemIds: e.itemIds.filter((id): id is string => typeof id === "string"), createdAt: e.createdAt ?? e.updatedAt } as Ensemble;
}

/** What to store for a cloud copy: null when the one here is as new, or the copy can't be read. */
export function ensembleFromCloud(raw: unknown, local: Ensemble | undefined): Ensemble | null {
  const incoming = readEnsemble(raw);
  if (!incoming || (local && local.updatedAt >= incoming.updatedAt)) return null;
  return { ...incoming, coverPhoto: incoming.coverPhoto ?? local?.coverPhoto };
}

/** Whether a delete made here still stands: not once the ensemble was edited elsewhere after it, or is already deleted. */
export function deleteStillStands(deletedAt: number | undefined, remote: RemoteStamp | undefined): boolean {
  if (deletedAt === undefined || !remote || remote.deletedAt) return false;
  return shouldPushAtStartup(deletedAt, remote);
}

export interface EnsembleStartupPlan {
  save: Ensemble[];
  /** Tombstones to send */
  delete: string[];
  /** Pending deletes with nothing left to do */
  settled: string[];
}

/** What to send after a download: ensembles the cloud lacks or has older, and deletes made while offline. */
export function ensembleStartupPlan(
  local: readonly Ensemble[], cloud: ReadonlyMap<string, RemoteStamp>, pending: PendingEnsembleDeletes,
): EnsembleStartupPlan {
  const ids = Object.keys(pending);
  const standing = ids.filter((id) => deleteStillStands(pending[id], cloud.get(id)));
  return {
    save: local.filter((e) => shouldPushAtStartup(e.updatedAt, cloud.get(e.id))),
    delete: standing,
    settled: ids.filter((id) => !standing.includes(id)),
  };
}

/** The document's `updatedAt`: the edit's own time, so a late upload doesn't look newer than it is. */
export const ensembleStamp = (ensemble: Pick<Ensemble, "updatedAt">): string => localUpdatedAtISO(ensemble.updatedAt);
