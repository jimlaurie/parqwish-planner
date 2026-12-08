"use client";

/**
 * web/src/lib/wish-sync.ts
 *
 * Bidirectional sync for wishes, trips, and tripWishSelections between
 * IndexedDB (Dexie) and Firestore.
 *
 * Architecture:
 *   - Local (Dexie) is the source of truth for reads — app is always fast.
 *   - Writes go to Dexie first (immediate UI update), then Firestore.
 *   - Firestore real-time listeners push remote changes back to Dexie.
 *   - Conflict resolution: last-write-wins on syncedAt ISO string.
 *
 * Encryption:
 *   - Full objects are AES-GCM-256 encrypted before Firestore writes.
 *   - Key derived from Firebase UID via HKDF-SHA256.
 *   - Firestore stores ciphertext only — unreadable without the key.
 */

import {
  getFirestore,
  collection,
  doc,
  setDoc,
  getDoc,
  updateDoc,
  deleteDoc,
  getDocs,
  query,
  where,
  onSnapshot,
  Timestamp,
  type Unsubscribe,
} from "firebase/firestore";
import app from "./firebase";
import { auth, isSyncEnabled } from "./auth";
import { deriveKey, encrypt as encryptRaw, decrypt as decryptRaw, generateRandomKey, wrapKey, unwrapKey, toBase64 } from "@shared/sync/crypto";
import { profileCount, profileDone, profileStart, profileStep } from "./sync-profile";

// Counted for the start-up profile (sync-profile.ts): each encrypt is one upload
const encrypt: typeof encryptRaw = (...args) => { profileCount("encrypt"); return encryptRaw(...args); };
const decrypt: typeof decryptRaw = (...args) => { profileCount("decrypt"); return decryptRaw(...args); };
import type { SyncedWishDoc, SyncedTripUser, SyncedKeyWrap } from "@shared/sync/firestore-schema";
import type { Wish, TripWishSelection } from "@shared/types/wish";
import { stampOwnerAccounts } from "@shared/selection-owners";
import { INVITE_TTL_MS, type Trip, type TripMember } from "@shared/types/trip";
import type { DayItemRecord } from "@shared/types/day-item";
import type { PackingItem, TripPackingSelection } from "@shared/types/packing";
import { isOlderEdit, shouldApplyRemote, shouldPushAtStartup, type RemoteStamp } from "@shared/sync-helpers";
import db, { type User, type TripTrail } from "./db";
import { isSameRecording, legacyTrailRowId, trailDocId, trailRowId } from "./trail-ids";
import { reassignRemovedUser } from "./reassign-user";
import { applyCompletion, carryOverTicks, claimLocalTicks, completionAccount, refreshTicks, withHouseholdPacked, withHouseholdTick } from "./completions";
import { isValidCompletion } from "@shared/completions";
import type { TripCompletion } from "@shared/types/completion";
import { startCollectionSync, stopCollectionSync } from "./collection-cloud";
import { COLLECTIONS_AVAILABLE } from "./feature-flags";
import { keepListening } from "./listener-retry";
import { StartupStamps, sameAsPulled, type StampKind } from "./startup-stamps";

const firestore = getFirestore(app);

// ==================== KEY CACHE ====================

let _keyCache: { uid: string; key: Uint8Array } | null = null;

async function getKey(uid: string): Promise<Uint8Array> {
  if (_keyCache?.uid === uid) return _keyCache.key;
  const key = await deriveKey(uid);
  _keyCache = { uid, key };
  return key;
}

// ==================== FIRESTORE HELPERS ====================

function wishesCol(uid: string) {
  return collection(firestore, "users", uid, "wishes");
}

function wishDoc(uid: string, wishId: string) {
  return doc(firestore, "users", uid, "wishes", wishId);
}

// ==================== PUSH (local → Firestore) ====================

/**
 * Encrypt and push a single wish to Firestore.
 * Called after every local wish write.
 */
export async function pushWish(wish: Wish, uid: string): Promise<void> {
  const key = await getKey(uid);
  const encryptedPayload = await encrypt(wish, key);

  const syncDoc: SyncedWishDoc = {
    id: wish.id,
    encryptedPayload,
    updatedAt: new Date().toISOString(),
  };

  await setDoc(wishDoc(uid, wish.id), syncDoc, { merge: false });

  // Clear pendingSync flag in Dexie
  await db.wishes.update(wish.id, { pendingSync: 0 } as Partial<Wish>);
}

/**
 * Push all locally pending wishes (pendingSync = 1) to Firestore.
 * Called on app focus / auth state change.
 */
export async function flushPendingWishes(uid: string): Promise<void> {
  const pending = await db.wishes
    .where("pendingSync")
    .equals(1)
    .toArray();

  await Promise.allSettled(pending.map((w) => pushWish(w, uid)));
}

// ==================== PULL (Firestore → local) ====================

/**
 * Pull all wishes from Firestore, decrypt, and merge into Dexie.
 * Uses last-write-wins: remote wins if its updatedAt is newer.
 */
export async function pullWishes(uid: string, stamps?: Map<string, RemoteStamp>): Promise<number> {
  const key = await getKey(uid);
  const snapshot = await getDocs(wishesCol(uid));
  let updated = 0;

  for (const docSnap of snapshot.docs) {
    const remote = docSnap.data() as SyncedWishDoc;
    stamps?.set(remote.id, { updatedAt: remote.updatedAt, deletedAt: remote.deletedAt });

    // Soft-deleted wish — remove wish and any orphaned selections locally
    if (remote.deletedAt) {
      const local = await db.wishes.get(remote.id);
      if (local) {
        await db.wishes.delete(remote.id);
        await db.tripWishSelections.where("wishId").equals(remote.id).delete();
        updated++;
      }
      continue;
    }

    const decrypted = await decrypt<Wish>(remote.encryptedPayload, key);
    if (!decrypted) continue; // decryption failure — skip

    const local = await db.wishes.get(remote.id);
    if (shouldApplyRemote(local, remote.updatedAt, decrypted)) {
      await db.wishes.put({ ...decrypted, pendingSync: 0 } as Wish);
      updated++;
    }
  }

  return updated;
}

// ==================== REAL-TIME LISTENER ====================

/**
 * Subscribe to Firestore wish changes for the signed-in user.
 * New/updated/deleted wishes from other devices arrive here in real time.
 * Returns an unsubscribe function.
 */
export function subscribeToWishes(uid: string, pulled?: ReadonlyMap<string, RemoteStamp>): Unsubscribe {
  // Cache key as a resolved value (not a promise) so a failed derivation
  // doesn't permanently poison the keyPromise across snapshots.
  let _key: Uint8Array | null = null;
  let firstPull = pulled; // only the first snapshot repeats what start-up's download read

  return onSnapshot(
    wishesCol(uid),
    async (snapshot) => {
      const seen = firstPull;
      firstPull = undefined;
      try {
        const changes = snapshot.docChanges();
        const fresh = changes.filter((c) => !sameAsPulled(seen, c.doc.data() as SyncedWishDoc));
        console.log("[wish-sync] snapshot fired —", changes.length, "changes", seen ? `(${changes.length - fresh.length} already pulled)` : "");

        if (!fresh.length) return;
        if (!_key) _key = await getKey(uid);
        const key = _key;

        for (const change of fresh) {
          const remote = change.doc.data() as SyncedWishDoc;

          if (change.type === "removed" || remote.deletedAt) {
            // Most are old tombstones (334 of 456 on one account): nothing here to delete
            if (await db.wishes.get(remote.id)) {
              await db.wishes.delete(remote.id);
              await db.tripWishSelections.where("wishId").equals(remote.id).delete();
            }
            continue;
          }

          const decrypted = await decrypt<Wish>(remote.encryptedPayload, key);
          if (!decrypted) {
            console.warn("[wish-sync] decryption failed for:", remote.id?.slice(-8));
            continue;
          }

          // Only apply if remote is newer than our local copy and changes it
          const local = await db.wishes.get(remote.id);
          if (shouldApplyRemote(local, remote.updatedAt, decrypted)) {
            await db.wishes.put({ ...decrypted, pendingSync: 0 } as Wish);
            console.log("[wish-sync] applied wish:", decrypted.title);
          }
        }
      } catch (err) {
        console.error("[wish-sync] snapshot processing error:", err);
        _key = null; // reset so next snapshot retries key derivation
      }
    },
    (err) => { if (!_stopping) console.error("[wish-sync] Firestore listener error:", err); }
  );
}

// ==================== SOFT DELETE ====================

/**
 * Mark a wish as deleted in Firestore (tombstone) so the deletion
 * propagates to all devices. The local delete should happen first via Dexie.
 */
export async function deleteWishRemote(
  wishId: string,
  uid: string
): Promise<void> {
  await setDoc(
    wishDoc(uid, wishId),
    { id: wishId, deletedAt: new Date().toISOString(), encryptedPayload: "", updatedAt: new Date().toISOString() },
    { merge: true }
  );
}

// ==================== SHARED TRIPS (Phase D) ====================
//
// Every trip — shared or not — lives at sharedTrips/{tripId} from the
// moment it's created (see CLAUDE.md "Every Trip lives here from day one").
// Trip content is encrypted with a random per-trip key, never the UID key,
// so any future collaborator can be granted access by wrapping a copy of
// that same key for their UID — no re-encryption of content when
// membership changes. See shared/sync/crypto.ts envelope encryption.

interface SyncedTripDoc {
  id: string;
  encryptedPayload: string;
  updatedAt: string;
  deletedAt?: string;
  members: Record<string, TripMember>;
}

function sharedTripsCol() {
  return collection(firestore, "sharedTrips");
}
function sharedTripDocRef(tripId: string) {
  return doc(firestore, "sharedTrips", tripId);
}
function keyWrapDocRef(tripId: string, uid: string) {
  return doc(firestore, "sharedTrips", tripId, "keyWraps", uid);
}

const _tripKeyCache = new Map<string, Uint8Array>();

/**
 * Resolve a trip's data key by unwrapping this uid's keyWrap doc. Cached
 * per tripId for the lifetime of the page — a trip's key never changes.
 *
 * Retries a few times if the keyWrap doc doesn't exist yet: createSharedTrip
 * writes the trip doc and its keyWrap in two separate round-trips, and a
 * caller (e.g. generating an invite right after creating a trip) can
 * legitimately race ahead of that write completing. Doesn't retry on a
 * doc that exists but fails to unwrap — that's a real error, not a timing
 * issue, and retrying it would just waste time before failing anyway.
 */
async function getTripKey(
  tripId: string,
  uid: string,
  retries = 3,
  delayMs = 400
): Promise<Uint8Array | null> {
  const cached = _tripKeyCache.get(tripId);
  if (cached) return cached;

  for (let attempt = 0; ; attempt++) {
    const wrapSnap = await getDoc(keyWrapDocRef(tripId, uid));
    if (wrapSnap.exists()) {
      const wrap = wrapSnap.data() as SyncedKeyWrap;
      const wrapperKey = await getKey(uid);
      const tripKey = await unwrapKey(wrap.wrappedKey, wrapperKey);
      if (tripKey) _tripKeyCache.set(tripId, tripKey);
      return tripKey;
    }
    if (attempt >= retries) return null;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
}

/**
 * Create a brand-new shared trip: generates its data key, wraps a copy for
 * the creator, and writes the trip document (members = { [uid]: owner })
 * plus the creator's own keyWrap. Every trip goes through this exactly once,
 * at creation — there's no separate "upgrade to shared" step later; a trip
 * that's never invited anyone just has a members map of size 1 forever.
 */
// Background createSharedTrip calls started by startSharedTripCreate, keyed
// by trip id, so anything that needs the remote trip doc to exist (invites)
// can wait for it without the trip-creation UI having to.
const _pendingSharedTripCreates = new Map<string, Promise<void>>();

/**
 * Kick off createSharedTrip without blocking the caller. Firestore writes
 * only resolve once the server acknowledges them, which can take arbitrarily
 * long on a slow or flaky connection — awaiting that in the New Trip modal
 * left it stuck on "Creating..." even though the trip was already saved
 * locally. The trip key is cached synchronously inside createSharedTrip, so
 * local work can continue immediately; createInvite awaits the pending
 * upload. A failure is logged and left to the startSync() self-heal sweep.
 */
export function startSharedTripCreate(trip: Trip, uid: string, displayName?: string): void {
  const pending = createSharedTrip(trip, uid, displayName)
    .catch((err) => console.error("[wish-sync] createSharedTrip failed; startSync will retry:", err))
    .finally(() => _pendingSharedTripCreates.delete(trip.id));
  _pendingSharedTripCreates.set(trip.id, pending);
}

/**
 * Resolves once a trip started with startSharedTripCreate exists remotely
 * (immediately if nothing is pending). Content written right after creating
 * a trip (e.g. a template's copied selections) waits on this, so it never
 * reaches Firestore before the trip doc its security rules check.
 */
export function whenTripCreated(tripId: string): Promise<void> {
  return _pendingSharedTripCreates.get(tripId) ?? Promise.resolve();
}

export async function createSharedTrip(trip: Trip, uid: string, displayName?: string): Promise<void> {
  const tripKey = generateRandomKey();
  _tripKeyCache.set(trip.id, tripKey);

  const wrapperKey = await getKey(uid);
  const wrappedKey = await wrapKey(tripKey, wrapperKey);

  const { members: _members, ...content } = trip;
  const encryptedPayload = await encrypt(content, tripKey);
  const members: Record<string, TripMember> = {
    [uid]: { role: "owner", joinedAt: new Date().toISOString(), ...(displayName ? { displayName } : {}) },
  };

  try {
    await setDoc(sharedTripDocRef(trip.id), {
      id: trip.id,
      encryptedPayload,
      updatedAt: new Date().toISOString(),
      members,
    });
  } catch (err) {
    // Most often: a cloud copy already exists under another owner. Don't
    // leave this attempt's key cached as if it were the trip's real key.
    _tripKeyCache.delete(trip.id);
    throw err;
  }
  await setDoc(keyWrapDocRef(trip.id, uid), {
    wrappedKey,
    updatedAt: new Date().toISOString(),
  });

  // Feed membership back into the local record — createSharedTrip is the
  // only place that ever sets it on the client.
  await db.trips.update(trip.id, { members });
}

/**
 * Push a content-only update (metadata edits) for a trip that already
 * exists in Firestore. Never touches `members` — Firestore rules only let
 * the Owner write this document at all, so a non-owner's push simply
 * fails with permission-denied (caught by the caller's .catch(() => {})).
 */
export async function pushTrip(trip: Trip, uid: string): Promise<void> {
  const tripKey = await getTripKey(trip.id, uid);
  if (!tripKey) {
    console.warn("[wish-sync] pushTrip: no trip key for", trip.id, "— trip may not be created remotely yet");
    return;
  }
  const { members: _members, ...content } = trip;
  const encryptedPayload = await encrypt(content, tripKey);
  await updateDoc(sharedTripDocRef(trip.id), {
    encryptedPayload,
    updatedAt: new Date().toISOString(),
  });
}

export async function deleteTripRemote(tripId: string, uid: string): Promise<void> {
  void uid; // kept for call-site symmetry with the other deleteXRemote helpers
  await updateDoc(sharedTripDocRef(tripId), {
    encryptedPayload: "",
    updatedAt: new Date().toISOString(),
    deletedAt: new Date().toISOString(),
  });
  _tripKeyCache.delete(tripId);
}

// A trip whose key wrap isn't there yet when its document arrives: Pal's
// Start a trip writes the document, then the key wrap (as createSharedTrip
// does), and the listener can see the first before the second. getTripKey's
// own retries cover about a second; past that, try again a few times rather
// than wait for the trip's next change (docs/start-trip-in-pal-design.md §4).
const LATE_KEY_RETRY_MS = [3_000, 10_000, 30_000];
const _lateKeyRetries = new Map<string, ReturnType<typeof setTimeout>>();

function retryWhenKeyArrives(uid: string, remote: SyncedTripDoc, attempt: number): void {
  if (attempt >= LATE_KEY_RETRY_MS.length || _lateKeyRetries.has(remote.id)) return;
  _lateKeyRetries.set(remote.id, setTimeout(() => {
    _lateKeyRetries.delete(remote.id);
    applyRemoteTrip(uid, remote, attempt + 1)
      .catch((err) => console.error("[wish-sync] late trip key retry failed:", remote.id, err));
  }, LATE_KEY_RETRY_MS[attempt]));
}

async function applyRemoteTrip(uid: string, remote: SyncedTripDoc, lateKeyAttempt = 0): Promise<void> {
  if (remote.deletedAt) { await db.trips.delete(remote.id); return; }
  const tripKey = await getTripKey(remote.id, uid);
  if (!tripKey) {
    console.warn("[wish-sync] no trip key yet for", remote.id, "— trying again shortly");
    retryWhenKeyArrives(uid, remote, lateKeyAttempt);
    return;
  }
  const decrypted = await decrypt<Omit<Trip, "members">>(remote.encryptedPayload, tripKey);
  if (!decrypted) return;
  const local = await db.trips.get(remote.id);
  // Only a copy that changes something: every load re-applied every trip
  // (shared/sync-conformance.ts, "skips a re-sent copy with nothing new")
  if (shouldApplyRemote(local, remote.updatedAt, decrypted)) {
    await db.trips.put({ ...decrypted, members: remote.members } as Trip);
  } else {
    // Content is locally newer, but membership is always Firestore's word.
    await db.trips.update(remote.id, { members: remote.members });
  }
  // Households decide whose ticks count as ours (src/lib/completions.ts)
  if (householdsKey(local?.members) !== householdsKey(remote.members)) await refreshTicks(remote.id, completionAccount());
}

/** Who is on the trip and in which household, to tell when ticks need working out again. */
function householdsKey(members: Record<string, TripMember> | undefined): string {
  return JSON.stringify(Object.entries(members ?? {}).map(([id, m]) => [id, m.household ?? id]).sort());
}

/** One-time pull of every shared trip this uid is a member of. Returns the
 *  tripIds found so the caller can pull each trip's content subcollections. */
export async function pullSharedTrips(uid: string, stamps?: StartupStamps): Promise<string[]> {
  const q = query(sharedTripsCol(), where(`members.${uid}`, "!=", null));
  const snapshot = await getDocs(q);
  const tripIds: string[] = [];
  for (const docSnap of snapshot.docs) {
    const remote = docSnap.data() as SyncedTripDoc;
    stamps?.record("trip", remote.id, remote);
    stamps?.markPulled("trip", remote.id);
    await applyRemoteTrip(uid, remote);
    if (!remote.deletedAt) tripIds.push(remote.id);
  }
  return tripIds;
}

// Per-trip content listeners (wishSelections/packingSelections/dayItems),
// keyed by tripId. Started/stopped as subscribeToSharedTrips sees this
// account's membership change.
const _tripContentUnsubs = new Map<string, Unsubscribe[]>();

function subscribeToSharedTrips(uid: string): Unsubscribe {
  const q = query(sharedTripsCol(), where(`members.${uid}`, "!=", null));
  return onSnapshot(
    q,
    async (snapshot) => {
      try {
        for (const change of snapshot.docChanges()) {
          const remote = change.doc.data() as SyncedTripDoc;

          if (change.type === "removed") {
            _tripContentUnsubs.get(remote.id)?.forEach((u) => u());
            _tripContentUnsubs.delete(remote.id);
            continue;
          }

          // The download just applied this copy; a later one (an edit) is applied here
          if (!seenAtStartup("trip", remote.id, remote)) await applyRemoteTrip(uid, remote);

          if (remote.deletedAt) {
            _tripContentUnsubs.get(remote.id)?.forEach((u) => u());
            _tripContentUnsubs.delete(remote.id);
            continue;
          }

          if (!_tripContentUnsubs.has(remote.id)) {
            // Each starts again if it's refused or loses a snapshot (lib/listener-retry.ts):
            // a trip made in this browser is seen before the server has it, and the
            // server refuses its content until then
            const id = remote.id;
            _tripContentUnsubs.set(id, [
              keepListening("selections", (lost) => subscribeToWishSelectionsForTrip(id, uid, lost)),
              keepListening("packingSelections", (lost) => subscribeToPackingSelectionsForTrip(id, uid, lost)),
              keepListening("dayItems", (lost) => subscribeToDayItemsForTrip(id, uid, lost)),
              keepListening("wish mirror", (lost) => subscribeToWishMirrorForTrip(id, uid, lost)),
              keepListening("packingItem mirror", (lost) => subscribeToPackingItemMirrorForTrip(id, uid, lost)),
              keepListening("trails", (lost) => subscribeToTrailsForTrip(id, uid, lost)),
              keepListening("photo metadata", (lost) => subscribeToPhotoMetadataForTrip(id, uid, lost)),
              keepListening("completions", (lost) => subscribeToCompletionsForTrip(id, uid, lost)),
            ]);
          }
        }
      } catch (err) {
        console.error("[wish-sync] sharedTrips snapshot error:", err);
      }
    },
    (err) => { if (!_stopping) console.error("[wish-sync] sharedTrips listener error:", err); }
  );
}

function unsubscribeAllTripContent(): void {
  for (const unsubs of _tripContentUnsubs.values()) unsubs.forEach((u) => u());
  _tripContentUnsubs.clear();
}

// ==================== TRIP INVITES (Phase D.3) ====================
//
// An invite grants a role on a trip to whoever holds its link — the
// Firestore doc alone isn't enough (see firestore.rules): the trip's data
// key is wrapped with deriveKey(inviteSecret), and inviteSecret only ever
// travels in the invite link's URL fragment, never written to Firestore.
// Accepting an invite is: unwrap the trip key with the secret, self-join
// (Firestore rules cross-check the invite is real/unexpired/role-matched),
// then wrap a fresh copy of the trip key for the invitee's own account key
// — same as any other member going forward.

export interface TripInvite {
  tripId: string;
  inviteId: string;
  role: "editor" | "viewer";
  expiresAt: number; // epoch ms, for client-side display/countdown
  createdBy: string;
}

function invitesCol(tripId: string) {
  return collection(firestore, "sharedTrips", tripId, "invites");
}
function inviteDocRef(tripId: string, inviteId: string) {
  return doc(firestore, "sharedTrips", tripId, "invites", inviteId);
}

// URL-safe base64 — invite secrets travel in a URL fragment, so standard
// base64's `+`, `/`, `=` need converting. deriveKey() treats this string as
// opaque input either way, so there's no need to convert it back to raw
// bytes on the accepting side — the same string in both directions is
// enough to derive the same wrapper key.
function toUrlSafeBase64(b64: string): string {
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Generate a fresh invite: a random secret (never stored), the trip key
 * wrapped with that secret, and a Firestore doc recording role + expiry.
 * Returns the full shareable link (secret lives only in the URL fragment).
 */
export async function createInvite(
  tripId: string,
  role: "editor" | "viewer",
  uid: string
): Promise<string> {
  // An invite is useless until the trip doc and the owner's keyWrap exist
  // remotely — wait for a just-created trip's background upload first.
  await _pendingSharedTripCreates.get(tripId);
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) throw new Error("createInvite: no trip key — is this trip synced yet?");

  const secretBytes = generateRandomKey(); // 256 bits is plenty for a 48h-lived secret
  const secret = toUrlSafeBase64(toBase64(secretBytes));
  const secretWrapperKey = await deriveKey(secret);
  const wrappedKey = await wrapKey(tripKey, secretWrapperKey);

  const expiresAtMs = Date.now() + INVITE_TTL_MS;
  const inviteRef = doc(invitesCol(tripId));
  await setDoc(inviteRef, {
    role,
    wrappedKey,
    createdBy: uid,
    createdAt: new Date().toISOString(),
    expiresAt: Timestamp.fromMillis(expiresAtMs),
  });

  const base = typeof window !== "undefined" ? window.location.origin : "https://parqwish.com";
  return `${base}/join#trip=${encodeURIComponent(tripId)}&invite=${encodeURIComponent(inviteRef.id)}&secret=${encodeURIComponent(secret)}`;
}

/** Revoke an invite before it's used or expires. Owner only (enforced by rules). */
export async function revokeInvite(tripId: string, inviteId: string): Promise<void> {
  await deleteDoc(inviteDocRef(tripId, inviteId));
}

/** Read + validate an invite's metadata (role, expiry) without accepting it. */
export async function getInvite(tripId: string, inviteId: string): Promise<TripInvite | null> {
  const snap = await getDoc(inviteDocRef(tripId, inviteId));
  if (!snap.exists()) return null;
  const data = snap.data() as { role: "editor" | "viewer"; createdBy: string; expiresAt: Timestamp };
  return {
    tripId,
    inviteId,
    role: data.role,
    createdBy: data.createdBy,
    expiresAt: data.expiresAt.toMillis(),
  };
}

/**
 * Accept an invite: unwrap the trip key with the secret from the link,
 * self-join the trip's members map (Firestore rules validate the invite
 * server-side), then wrap a fresh copy of the trip key for this account —
 * from this point on the invitee is a normal member using getTripKey()
 * like everyone else. Returns the joined trip's plaintext content so the
 * caller can show something immediately without waiting for the next pull.
 */
export async function acceptInvite(
  tripId: string,
  inviteId: string,
  secret: string,
  uid: string,
  displayName: string
): Promise<void> {
  const inviteSnap = await getDoc(inviteDocRef(tripId, inviteId));
  if (!inviteSnap.exists()) throw new Error("This invite is no longer valid.");
  const invite = inviteSnap.data() as { role: "editor" | "viewer"; wrappedKey: string; expiresAt: Timestamp };
  if (invite.expiresAt.toMillis() < Date.now()) throw new Error("This invite has expired.");

  const secretWrapperKey = await deriveKey(secret);
  const tripKey = await unwrapKey(invite.wrappedKey, secretWrapperKey);
  if (!tripKey) throw new Error("This invite link looks corrupted — ask for a new one.");

  // Can't getDoc the trip first to check/merge current membership — the
  // read rule requires isMember(), and we aren't one yet. Instead, update
  // just the members.{uid} field path: Firestore resolves the rule against
  // the full resulting document either way, so this self-join is exactly
  // as valid as if we'd read-then-merged, without needing read access.
  const tripRef = sharedTripDocRef(tripId);
  const newMember: TripMember = {
    role: invite.role,
    joinedAt: new Date().toISOString(),
    invitedBy: inviteId,
    displayName,
  };
  try {
    await updateDoc(tripRef, { [`members.${uid}`]: newMember });
  } catch (err) {
    // The self-join rule branch only fires for a non-member — a repeat
    // attempt (re-clicked an old link) lands here instead. Confirm via
    // keyWraps, which only an existing member can read, before treating
    // the failure as "already joined" rather than a real error.
    const alreadyMember = await getDoc(keyWrapDocRef(tripId, uid))
      .then((s) => s.exists())
      .catch(() => false);
    if (!alreadyMember) throw err;
  }

  // Wrap our own copy with this account's key so future syncs use the
  // normal per-account keyWrap path, same as every other member.
  const accountKey = await getKey(uid);
  const wrappedForMe = await wrapKey(tripKey, accountKey);
  await setDoc(keyWrapDocRef(tripId, uid), {
    wrappedKey: wrappedForMe,
    updatedAt: new Date().toISOString(),
  });

  _tripKeyCache.set(tripId, tripKey);
}

/**
 * Change how a member is shown to other collaborators. Any existing member
 * can rename THEMSELVES (targetUid === their own uid); only the Owner can
 * rename anyone else — both are enforced by firestore.rules, not by this
 * function. Uses a members.{uid}.displayName field-path update rather than
 * read-then-merge so it works even for a member who can't necessarily read
 * every other field on the trip doc's members map.
 */
export async function updateMemberDisplayName(
  tripId: string,
  targetUid: string,
  displayName: string
): Promise<void> {
  await updateDoc(sharedTripDocRef(tripId), {
    [`members.${targetUid}.displayName`]: displayName,
  });
}

/**
 * Change an existing member's role. Firestore rules only let the trip
 * Owner's write through (see firestore.rules isOwner() branch on
 * sharedTrips/{tripId}) — a non-owner calling this gets permission-denied.
 */
export async function updateMemberRole(
  tripId: string,
  targetUid: string,
  newRole: "editor" | "viewer"
): Promise<void> {
  const tripSnap = await getDoc(sharedTripDocRef(tripId));
  if (!tripSnap.exists()) throw new Error("This trip no longer exists.");
  const remote = tripSnap.data() as SyncedTripDoc;
  const existing = remote.members[targetUid];
  if (!existing) throw new Error("That person is no longer a member.");
  await updateDoc(sharedTripDocRef(tripId), {
    members: { ...remote.members, [targetUid]: { ...existing, role: newRole } },
  });
}

/**
 * Put a member in another member's household (`household`: that member's
 * uid, or their household's), or back in their own (undefined). Accounts in
 * one household share "done on this trip" ticks. Owner-only, enforced by
 * firestore.rules like updateMemberRole.
 */
export async function updateMemberHousehold(tripId: string, targetUid: string, household: string | undefined): Promise<void> {
  const tripSnap = await getDoc(sharedTripDocRef(tripId));
  if (!tripSnap.exists()) throw new Error("This trip no longer exists.");
  const remote = tripSnap.data() as SyncedTripDoc;
  const existing = remote.members[targetUid];
  if (!existing) throw new Error("That person is no longer a member.");
  const entry: TripMember = { ...existing };
  if (household && household !== targetUid) entry.household = household;
  else delete entry.household;
  await updateDoc(sharedTripDocRef(tripId), { members: { ...remote.members, [targetUid]: entry } });
}

/**
 * Revoke a member's access. Owner-only, same as updateMemberRole. Note this
 * only stops *future* sync for that member — any data they already pulled
 * to their device before removal stays there, decrypted, same tradeoff as
 * every local-first E2E-encrypted app (there's no way to remotely erase
 * data already on a device you don't control).
 */
export async function removeMember(tripId: string, targetUid: string): Promise<void> {
  const tripSnap = await getDoc(sharedTripDocRef(tripId));
  if (!tripSnap.exists()) throw new Error("This trip no longer exists.");
  const remote = tripSnap.data() as SyncedTripDoc;
  const updated = { ...remote.members };
  delete updated[targetUid];
  await updateDoc(sharedTripDocRef(tripId), { members: updated });
}

// ==================== TRIP WISH SELECTIONS ====================

function wishSelectionsCol(tripId: string) {
  return collection(firestore, "sharedTrips", tripId, "wishSelections");
}
function wishSelectionDocRef(tripId: string, id: string) {
  return doc(firestore, "sharedTrips", tripId, "wishSelections", id);
}

export async function pushSelection(sel: TripWishSelection, uid: string): Promise<void> {
  const tripKey = await getTripKey(sel.tripId, uid);
  if (!tripKey) { console.warn("[wish-sync] pushSelection: no trip key for", sel.tripId); return; }
  // Stamped at push time (not creation) — see TripWishSelection.authorUid docs.
  // Owners added on this device carry no account yet; they're this account's
  // Trip Users, so they get this uid (shared/selection-owners.ts).
  const encryptedPayload = await encrypt({ ...sel, owners: stampOwnerAccounts(sel.owners, uid), authorUid: uid }, tripKey);
  await setDoc(wishSelectionDocRef(sel.tripId, sel.id), {
    id: sel.id,
    encryptedPayload,
    updatedAt: new Date().toISOString(),
  });
}

export async function deleteSelectionRemote(selId: string, uid: string, tripId: string): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  await setDoc(wishSelectionDocRef(tripId, selId), {
    id: selId,
    encryptedPayload: "",
    updatedAt: new Date().toISOString(),
    deletedAt: new Date().toISOString(),
  }, { merge: true });
}

async function pullWishSelectionsForTrip(tripId: string, uid: string, stamps?: StartupStamps): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  const snapshot = await getDocs(wishSelectionsCol(tripId));
  for (const docSnap of snapshot.docs) {
    stamps?.record("selection", tripId, docSnap.data() as SyncedWishDoc);
    const remote = docSnap.data() as SyncedWishDoc;
    if (remote.deletedAt) { await db.tripWishSelections.delete(remote.id); continue; }
    const raw = await decrypt<TripWishSelection>(remote.encryptedPayload, tripKey);
    if (!raw) continue;
    const decrypted = await withHouseholdTick(raw);
    const local = await db.tripWishSelections.get(remote.id);
    if (shouldApplyRemote(local, remote.updatedAt, decrypted)) {
      await db.tripWishSelections.put(decrypted);
    }
  }
  stamps?.markPulled("selection", tripId);
}

function subscribeToWishSelectionsForTrip(tripId: string, uid: string, lost: (why: unknown) => void): Unsubscribe {
  let _key: Uint8Array | null = null;
  return onSnapshot(
    wishSelectionsCol(tripId),
    async (snapshot) => {
      try {
        if (!_key) _key = await getTripKey(tripId, uid);
        if (!_key) { lost(new Error("no trip key yet")); return; }
        const key = _key;
        for (const change of snapshot.docChanges()) {
          const remote = change.doc.data() as SyncedWishDoc;
          if (change.type !== "removed" && seenAtStartup("selection", tripId, remote)) continue; // the download just handled it
          if (change.type === "removed" || remote.deletedAt) {
            await db.tripWishSelections.delete(remote.id); continue;
          }
          const raw = await decrypt<TripWishSelection>(remote.encryptedPayload, key);
          if (!raw) continue;
          const decrypted = await withHouseholdTick(raw);
          const local = await db.tripWishSelections.get(remote.id);
          if (shouldApplyRemote(local, remote.updatedAt, decrypted)) {
            await db.tripWishSelections.put(decrypted);
          }
        }
      } catch (err) {
        console.error("[wish-sync] selections snapshot error:", err);
        _key = null;
        lost(err);
      }
    },
    (err) => { if (!_stopping) { console.error("[wish-sync] selections listener error:", err); lost(err); } }
  );
}

// ==================== TRIP WISH CONTENT MIRROR ====================
//
// wishSelections only stores a reference (wishId) — the actual wish content
// lives in users/{uid}/wishes, readable only by the account that created it
// (see firestore.rules users/{uid} rule). Without a mirror, anything an
// Editor adds would be invisible to every other member. This is a per-trip
// copy of the wish, encrypted with the TRIP key (not the author's account
// key) so any current member can decrypt it. No photo stripping here —
// matches pushWish's existing account-level behavior (unlike day items and
// packing items, wishes have never stripped photos before syncing).

function wishMirrorCol(tripId: string) {
  return collection(firestore, "sharedTrips", tripId, "wishes");
}
function wishMirrorDocRef(tripId: string, wishId: string) {
  return doc(firestore, "sharedTrips", tripId, "wishes", wishId);
}

export async function pushWishMirror(tripId: string, wish: Wish, uid: string): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) { console.warn("[wish-sync] pushWishMirror: no trip key for", tripId); return; }
  const encryptedPayload = await encrypt(wish, tripKey);
  await setDoc(wishMirrorDocRef(tripId, wish.id), {
    id: wish.id,
    encryptedPayload,
    updatedAt: new Date().toISOString(),
  });
}

export async function deleteWishMirrorRemote(tripId: string, wishId: string, uid: string): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  await setDoc(wishMirrorDocRef(tripId, wishId), {
    id: wishId,
    encryptedPayload: "",
    updatedAt: new Date().toISOString(),
    deletedAt: new Date().toISOString(),
  }, { merge: true });
}

async function pullWishMirrorForTrip(tripId: string, uid: string, stamps?: StartupStamps): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  const snapshot = await getDocs(wishMirrorCol(tripId));
  for (const docSnap of snapshot.docs) {
    stamps?.record("wishMirror", tripId, docSnap.data() as SyncedWishDoc);
    const remote = docSnap.data() as SyncedWishDoc;
    // A mirror tombstone means "no longer part of this trip", not "the wish
    // doesn't exist" — db.wishes is a shared, un-trip-scoped table, and the
    // account-level pullWishes/subscribeToWishes already own the real
    // delete-from-catalog signal. Removing it here on every unselect would
    // wrongly wipe it out from other trips or the owner's own catalog.
    if (remote.deletedAt) continue;
    const decrypted = await decrypt<Wish>(remote.encryptedPayload, tripKey);
    if (!decrypted) continue;
    const local = await db.wishes.get(remote.id);
    // Never an older edit than this browser's: a mirror pushed late from an old copy (isOlderEdit)
    if (shouldApplyRemote(local, remote.updatedAt, decrypted) && !isOlderEdit(decrypted, local)) {
      await db.wishes.put({ ...decrypted, pendingSync: 0 } as Wish);
    }
  }
  stamps?.markPulled("wishMirror", tripId);
}

function subscribeToWishMirrorForTrip(tripId: string, uid: string, lost: (why: unknown) => void): Unsubscribe {
  let _key: Uint8Array | null = null;
  return onSnapshot(
    wishMirrorCol(tripId),
    async (snapshot) => {
      try {
        if (!_key) _key = await getTripKey(tripId, uid);
        if (!_key) { lost(new Error("no trip key yet")); return; }
        const key = _key;
        for (const change of snapshot.docChanges()) {
          const remote = change.doc.data() as SyncedWishDoc;
          if (change.type !== "removed" && seenAtStartup("wishMirror", tripId, remote)) continue; // the download just handled it
          if (change.type === "removed" || remote.deletedAt) continue;
          const decrypted = await decrypt<Wish>(remote.encryptedPayload, key);
          if (!decrypted) continue;
          const local = await db.wishes.get(remote.id);
          if (shouldApplyRemote(local, remote.updatedAt, decrypted) && !isOlderEdit(decrypted, local)) {
            await db.wishes.put({ ...decrypted, pendingSync: 0 } as Wish);
          }
        }
      } catch (err) {
        console.error("[wish-sync] wish mirror snapshot error:", err);
        _key = null;
        lost(err);
      }
    },
    (err) => { if (!_stopping) { console.error("[wish-sync] wish mirror listener error:", err); lost(err); } }
  );
}

// ==================== TRIP USERS ====================
// Syncs Trip User profiles (name/color/role) — see SyncedTripUser in
// shared/sync/firestore-schema.ts for the reconciliation rules this
// implements (id-match wins, name-match skips to avoid a duplicate,
// deletes are synced as a name-verified tombstone).

function tripUsersCol(uid: string) {
  return collection(firestore, "users", uid, "tripUsers");
}
function tripUserDocRef(uid: string, id: string) {
  return doc(firestore, "users", uid, "tripUsers", id);
}

export async function pushTripUser(user: User, uid: string): Promise<void> {
  const key = await getKey(uid);
  const payload: SyncedTripUser = { id: user.id, name: user.name, color: user.color, role: user.role };
  const encryptedPayload = await encrypt(payload, key);
  await setDoc(tripUserDocRef(uid, user.id), {
    id: user.id,
    encryptedPayload,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Tombstone a trip user. Unlike deleteWishRemote, the payload is kept
 * populated (not cleared) so the receiving device can verify the local
 * profile it's about to delete is still the same person before doing so.
 */
export async function deleteTripUserRemote(user: User, uid: string): Promise<void> {
  const key = await getKey(uid);
  const payload: SyncedTripUser = { id: user.id, name: user.name, color: user.color, role: user.role };
  const encryptedPayload = await encrypt(payload, key);
  await setDoc(
    tripUserDocRef(uid, user.id),
    { id: user.id, encryptedPayload, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    { merge: true }
  );
}

/**
 * Apply a decrypted remote trip user to local storage.
 * - Tombstoned (remote.deletedAt set): delete the local profile ONLY if it
 *   still exists and its name matches the tombstone's name — a mismatch
 *   means this id collided with a different local person, so skip and log
 *   rather than deleting the wrong profile. Never deletes user_primary.
 * - Local record with the same id: last-write-wins on updatedAt.
 * - No local record, but a local user already has the same name: skip —
 *   this is the cross-device id-collision case (Finding 2 in the sync
 *   analysis). Auto-merging risks silently combining two different family
 *   members who share a name, so we log and leave both sides as-is; the
 *   user can rename one profile to resolve it manually.
 * - Otherwise: create a new local user with the incoming id.
 * Returns true when it wrote something here.
 */
async function applyRemoteTripUser(remote: SyncedWishDoc, decrypted: SyncedTripUser | null): Promise<boolean> {
  if (remote.deletedAt) {
    if (remote.id === "user_primary") return false;
    const local = await db.users.get(remote.id);
    if (!local) return false; // already gone locally
    if (!decrypted) return false; // can't verify identity, skip for safety

    if (local.name.trim().toLowerCase() !== decrypted.name.trim().toLowerCase()) {
      console.warn(
        `[wish-sync] Trip user delete for "${decrypted.name}" (${remote.id}) doesn't match local name "${local.name}" — skipping to avoid deleting the wrong profile.`
      );
      return false;
    }

    // Same reassignment as a local removal; the device that removed them
    // pushes the saved items it changed
    await reassignRemovedUser(remote.id, auth.currentUser?.uid);
    await db.users.delete(remote.id);
    return true;
  }

  if (!decrypted) return false;

  const local = await db.users.get(decrypted.id);
  // The stored copy keeps the cloud's time (below), so the same copy is never applied twice
  if (local && !shouldApplyRemote(local, remote.updatedAt, { name: decrypted.name, color: decrypted.color, role: decrypted.role })) return false;

  // The cloud copy's own time: stamping now made every downloaded profile
  // look like a local edit, which startSync then pushed back at every load
  const remoteTime = Date.parse(remote.updatedAt) || Date.now();
  if (local) {
    await db.users.update(decrypted.id, {
      name: decrypted.name,
      color: decrypted.color,
      role: decrypted.role,
      updatedAt: remoteTime,
    });
    return true;
  }

  const allLocal = await db.users.toArray();
  const nameCollision = allLocal.find(
    (u) => u.name.trim().toLowerCase() === decrypted.name.trim().toLowerCase()
  );
  if (nameCollision) {
    console.warn(
      `[wish-sync] Trip user "${decrypted.name}" (${decrypted.id}) collides by name with local user ${nameCollision.id} — skipping to avoid a duplicate profile.`
    );
    return false;
  }

  if (allLocal.length >= 6) {
    console.warn(`[wish-sync] Skipping synced trip user "${decrypted.name}" — already at the 6-user limit.`);
    return false;
  }

  await db.users.add({
    id: decrypted.id,
    name: decrypted.name,
    color: decrypted.color,
    role: decrypted.role,
    createdAt: Date.now(),
    updatedAt: remoteTime,
    syncedFromMobile: true,
  });
  return true;
}

export async function pullTripUsers(uid: string, stamps?: Map<string, RemoteStamp>): Promise<void> {
  const key = await getKey(uid);
  const snapshot = await getDocs(tripUsersCol(uid));
  for (const docSnap of snapshot.docs) {
    const remote = docSnap.data() as SyncedWishDoc;
    stamps?.set(remote.id, { updatedAt: remote.updatedAt, deletedAt: remote.deletedAt });
    const decrypted = remote.encryptedPayload ? await decrypt<SyncedTripUser>(remote.encryptedPayload, key) : null;
    if (!remote.deletedAt && !decrypted) continue;
    await applyRemoteTripUser(remote, decrypted);
  }
}

function subscribeToTripUsers(uid: string, pulled?: ReadonlyMap<string, RemoteStamp>): Unsubscribe {
  let _key: Uint8Array | null = null;
  let firstPull = pulled; // only the first snapshot repeats what start-up's download read
  return onSnapshot(
    tripUsersCol(uid),
    async (snapshot) => {
      const seen = firstPull;
      firstPull = undefined;
      try {
        const fresh = snapshot.docChanges().filter((c) => !sameAsPulled(seen, c.doc.data() as SyncedWishDoc));
        if (!fresh.length) return;
        if (!_key) _key = await getKey(uid);
        const key = _key;
        for (const change of fresh) {
          const remote = change.doc.data() as SyncedWishDoc;
          if (change.type === "removed") continue;
          const decrypted = remote.encryptedPayload
            ? await decrypt<SyncedTripUser>(remote.encryptedPayload, key)
            : null;
          if (!remote.deletedAt && !decrypted) continue;
          // Logged only when something was written (it said "applied" for every profile at each load)
          if (await applyRemoteTripUser(remote, decrypted)) console.log("[wish-sync] applied tripUser:", decrypted?.name ?? remote.id);
        }
      } catch (err) {
        console.error("[wish-sync] tripUsers snapshot error:", err);
        _key = null;
      }
    },
    (err) => { if (!_stopping) console.error("[wish-sync] tripUsers listener error:", err); }
  );
}

// ==================== DAY ITEMS ====================

function dayItemsCol(tripId: string) {
  return collection(firestore, "sharedTrips", tripId, "dayItems");
}
function dayItemDocRef(tripId: string, id: string) {
  return doc(firestore, "sharedTrips", tripId, "dayItems", id);
}

/** Strip photos before syncing — base64 blobs are too large for Firestore and
 *  are excluded from cloud sync per the privacy policy. */
function stripPhotos(item: DayItemRecord): DayItemRecord {
  const { photos: _photos, ...rest } = item;
  return rest as DayItemRecord;
}

export async function pushDayItem(item: DayItemRecord, uid: string): Promise<void> {
  const tripKey = await getTripKey(item.tripId, uid);
  if (!tripKey) { console.warn("[wish-sync] pushDayItem: no trip key for", item.tripId); return; }
  // Stamped at push time (not creation) — see TripWishSelection.authorUid docs.
  const encryptedPayload = await encrypt({ ...stripPhotos(item), authorUid: uid }, tripKey);
  await setDoc(dayItemDocRef(item.tripId, item.id), {
    id: item.id,
    encryptedPayload,
    updatedAt: new Date(item.updatedAt).toISOString(),
  });
}

export async function deleteDayItemRemote(id: string, uid: string, tripId: string): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  await setDoc(dayItemDocRef(tripId, id), {
    id,
    encryptedPayload: "",
    updatedAt: new Date().toISOString(),
    deletedAt: new Date().toISOString(),
  }, { merge: true });
}

async function pullDayItemsForTrip(tripId: string, uid: string, stamps?: StartupStamps): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  const snapshot = await getDocs(dayItemsCol(tripId));
  for (const docSnap of snapshot.docs) {
    stamps?.record("dayItem", tripId, docSnap.data() as SyncedWishDoc);
    const remote = docSnap.data() as SyncedWishDoc;
    if (remote.deletedAt) { await db.dayItems.delete(remote.id); continue; }
    const decrypted = await decrypt<DayItemRecord>(remote.encryptedPayload, tripKey);
    if (!decrypted) continue;
    const local = await db.dayItems.get(remote.id);
    if (shouldApplyRemote(local, remote.updatedAt, { ...decrypted, tripId })) {
      // Preserve local photos — remote never carries them. Stamp tripId from
      // the collection path, not the payload — mobile-authored items never
      // carry one (mobile has no trip concept), so trusting the payload
      // left them un-indexed and invisible in the [tripId+date] query.
      await db.dayItems.put({ ...decrypted, tripId, photos: local?.photos });
    }
  }
  stamps?.markPulled("dayItem", tripId);
}

function subscribeToDayItemsForTrip(tripId: string, uid: string, lost: (why: unknown) => void): Unsubscribe {
  let _key: Uint8Array | null = null;
  return onSnapshot(
    dayItemsCol(tripId),
    async (snapshot) => {
      try {
        if (!_key) _key = await getTripKey(tripId, uid);
        if (!_key) { lost(new Error("no trip key yet")); return; }
        const key = _key;
        for (const change of snapshot.docChanges()) {
          const remote = change.doc.data() as SyncedWishDoc;
          if (change.type !== "removed" && seenAtStartup("dayItem", tripId, remote)) continue; // the download just handled it
          if (change.type === "removed" || remote.deletedAt) {
            await db.dayItems.delete(remote.id); continue;
          }
          const decrypted = await decrypt<DayItemRecord>(remote.encryptedPayload, key);
          if (!decrypted) continue;
          const local = await db.dayItems.get(remote.id);
          if (shouldApplyRemote(local, remote.updatedAt, { ...decrypted, tripId })) {
            // See the matching comment in pullDayItemsForTrip — tripId comes
            // from the collection path, not the (possibly mobile-authored,
            // tripId-less) decrypted payload.
            await db.dayItems.put({ ...decrypted, tripId, photos: local?.photos });
          }
        }
      } catch (err) {
        console.error("[wish-sync] dayItems snapshot error:", err);
        _key = null;
        lost(err);
      }
    },
    (err) => { if (!_stopping) { console.error("[wish-sync] dayItems listener error:", err); lost(err); } }
  );
}

// ==================== GPS TRAILS (Phase 3B) ====================
//
// Only the mobile app has GPS hardware, so content is one-way: mobile pushes
// (utils/WishSyncManager.ts pushTrailNow), the PWA pulls/subscribes but never
// writes trail content back. Trails are always pushed as the full
// accumulated day, so there's no field-level merge to do — the latest
// remote write always simply replaces the local copy.
//
// Deletion is a deliberate, narrow exception: the PWA's TrailGallery is the
// only place a trail is ever viewed, so it's also where a user deletes one
// (deleteTrailRemote below) — independent of which device recorded it.

function trailsCol(tripId: string) {
  return collection(firestore, "sharedTrips", tripId, "trails");
}
function trailDocRef(tripId: string, id: string) {
  return doc(firestore, "sharedTrips", tripId, "trails", id);
}

interface TrailPayload {
  id: string;
  date: string;
  userId: string;
  /** Pal 1.1.0+; older pushes carry the account only in the doc's plaintext authorUid */
  authorUid?: string;
  resolution: "high" | "medium" | "low";
  points: Array<{ latitude: number; longitude: number; timestamp: number; accuracy: number }>;
  distanceMiles: number;
  durationMinutes: number;
  pointCount: number;
}

/**
 * Delete a trail everywhere: tombstone its account-keyed doc and, when Pal
 * before 1.1.0 left a copy under the old {date}__{userId} id written by the
 * same account, that one too, so an older phone's next push doesn't bring it
 * back. The old id is shared across accounts, so a copy written by someone
 * else is left alone.
 */
export async function deleteTrailRemote(tripId: string, trail: Pick<TripTrail, "date" | "userId" | "authorUid">, uid: string): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  const tombstone = (id: string) => setDoc(trailDocRef(tripId, id), {
    id,
    encryptedPayload: "",
    updatedAt: new Date().toISOString(),
    deletedAt: new Date().toISOString(),
  }, { merge: true });
  const legacyId = trailDocId(trail.date, trail.userId);
  if (trail.authorUid) await tombstone(trailDocId(trail.date, trail.userId, trail.authorUid));
  const legacy = await getDoc(trailDocRef(tripId, legacyId));
  const legacyAuthor = legacy.exists() ? (legacy.data() as SyncedWishDoc).authorUid : undefined;
  if (legacy.exists() && (!trail.authorUid || legacyAuthor === trail.authorUid)) await tombstone(legacyId);
}

/**
 * Store a pulled trail under its account (src/lib/trail-ids.ts). The account
 * comes from the doc's plaintext authorUid, so a push from Pal before 1.1.0
 * ({date}__{userId}) and from 1.1.0 ({date}__{authorUid}__{userId}) land in
 * the same row. A trail only grows, so a copy with fewer points never
 * replaces a longer one; an older copy of the same recording stored under
 * the pre-account id is removed.
 */
async function applyRemoteTrail(tripId: string, tripKey: Uint8Array, remote: SyncedWishDoc): Promise<void> {
  if (remote.deletedAt) {
    // The doc id is "{date}__{authorUid}__{userId}" (or the older
    // "{date}__{userId}"), and the row id is "{tripId}__" + that —
    // reconstructable without decrypting, same pattern as photo metadata below.
    await db.trails.delete(`${tripId}__${remote.id}`);
    return;
  }
  const decrypted = await decrypt<TrailPayload>(remote.encryptedPayload, tripKey);
  if (!decrypted) return;
  const authorUid = decrypted.authorUid ?? remote.authorUid;
  const row: TripTrail = {
    id: trailRowId(tripId, decrypted.date, decrypted.userId, authorUid),
    tripId,
    userId: decrypted.userId,
    authorUid,
    date: decrypted.date,
    resolution: decrypted.resolution,
    points: decrypted.points,
    distanceMiles: decrypted.distanceMiles,
    durationMinutes: decrypted.durationMinutes,
    pointCount: decrypted.pointCount,
    importedAt: Date.now(),
  };
  const existing = await db.trails.get(row.id);
  if (!existing || existing.pointCount <= row.pointCount) await db.trails.put(row);
  if (!authorUid) return;
  const legacyId = legacyTrailRowId(tripId, row.date, row.userId);
  const legacy = await db.trails.get(legacyId);
  if (legacy && isSameRecording(legacy, row)) await db.trails.delete(legacyId);
}

async function pullTrailsForTrip(tripId: string, uid: string, stamps?: StartupStamps): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  const snapshot = await getDocs(trailsCol(tripId));
  for (const docSnap of snapshot.docs) {
    stamps?.record("trail", tripId, docSnap.data() as SyncedWishDoc);
    const remote = docSnap.data() as SyncedWishDoc;
    await applyRemoteTrail(tripId, tripKey, remote);
  }
  stamps?.markPulled("trail", tripId);
}

function subscribeToTrailsForTrip(tripId: string, uid: string, lost: (why: unknown) => void): Unsubscribe {
  let _key: Uint8Array | null = null;
  return onSnapshot(
    trailsCol(tripId),
    async (snapshot) => {
      try {
        if (!_key) _key = await getTripKey(tripId, uid);
        if (!_key) { lost(new Error("no trip key yet")); return; }
        const key = _key;
        for (const change of snapshot.docChanges()) {
          if (change.type === "removed") continue;
          const remote = change.doc.data() as SyncedWishDoc;
          if (seenAtStartup("trail", tripId, remote)) continue; // the download just handled it
          await applyRemoteTrail(tripId, key, remote);
        }
      } catch (err) {
        console.error("[wish-sync] trails snapshot error:", err);
        _key = null;
        lost(err);
      }
    },
    (err) => { if (!_stopping) { console.error("[wish-sync] trails listener error:", err); lost(err); } }
  );
}

// ==================== TRIP COMPLETIONS ====================
// "Done on this trip" ticks, one doc per item, account and app
// (src/lib/completions.ts). Each account writes only its own docs, so the
// plaintext authorUid is set for firestore.rules to check, as for trails.
// A pulled doc whose payload doesn't match its id and author is ignored.

function completionsCol(tripId: string) {
  return collection(firestore, "sharedTrips", tripId, "completions");
}
function completionDocRef(tripId: string, id: string) {
  return doc(firestore, "sharedTrips", tripId, "completions", id);
}

export async function pushCompletion(record: TripCompletion, uid: string): Promise<void> {
  if (record.authorUid !== uid) return; // another account's (or a local, unclaimed) tick isn't ours to write
  const tripKey = await getTripKey(record.tripId, uid);
  if (!tripKey) return; // trip not shared: the tick stays local until it is
  await setDoc(completionDocRef(record.tripId, record.id), {
    id: record.id,
    encryptedPayload: await encrypt(record, tripKey),
    updatedAt: new Date().toISOString(),
    authorUid: uid,
  });
}

export async function deleteCompletionRemote(tripId: string, id: string, uid: string): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  await setDoc(completionDocRef(tripId, id), {
    id,
    encryptedPayload: "",
    updatedAt: new Date().toISOString(),
    deletedAt: new Date().toISOString(),
    authorUid: uid,
  }, { merge: true });
}

async function applyRemoteCompletion(tripId: string, tripKey: Uint8Array, remote: SyncedWishDoc): Promise<void> {
  if (remote.deletedAt) { await applyCompletion(tripId, remote.id, null); return; }
  const decrypted = await decrypt<TripCompletion>(remote.encryptedPayload, tripKey);
  if (!isValidCompletion(decrypted, remote.id, remote.authorUid) || decrypted.tripId !== tripId) {
    console.warn("[wish-sync] ignored a completion that doesn't match its doc:", remote.id.slice(-24));
    return;
  }
  await applyCompletion(tripId, remote.id, decrypted);
}

async function pullCompletionsForTrip(tripId: string, uid: string, stamps?: StartupStamps): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  const snapshot = await getDocs(completionsCol(tripId));
  for (const docSnap of snapshot.docs) {
    stamps?.record("completion", tripId, docSnap.data() as SyncedWishDoc);
    await applyRemoteCompletion(tripId, tripKey, docSnap.data() as SyncedWishDoc);
  }
  stamps?.markPulled("completion", tripId);
}

function subscribeToCompletionsForTrip(tripId: string, uid: string, lost: (why: unknown) => void): Unsubscribe {
  let _key: Uint8Array | null = null;
  return onSnapshot(
    completionsCol(tripId),
    async (snapshot) => {
      try {
        if (!_key) _key = await getTripKey(tripId, uid);
        if (!_key) { lost(new Error("no trip key yet")); return; }
        const key = _key;
        for (const change of snapshot.docChanges()) {
          const remote = change.doc.data() as SyncedWishDoc;
          if (change.type !== "removed" && seenAtStartup("completion", tripId, remote)) continue; // the download just handled it
          if (change.type === "removed") { await applyCompletion(tripId, remote.id, null); continue; }
          await applyRemoteCompletion(tripId, key, remote);
        }
      } catch (err) {
        console.error("[wish-sync] completions snapshot error:", err);
        _key = null;
        lost(err);
      }
    },
    (err) => { if (!_stopping) { console.error("[wish-sync] completions listener error:", err); lost(err); } }
  );
}

// ==================== PHOTO METADATA (Phase 3C) — pull/subscribe only ====================
//
// Never the image bytes — id/itemId/itemType/timestamp/location only.
// Mobile-authored only (utils/WishSyncManager.ts pushPhotoMetadataNow); the
// PWA pulls/subscribes but never writes back. Same always-replace merge
// policy as trails — there's no local-only field to preserve, so the latest
// remote write simply replaces the local copy.

function photosCol(tripId: string) {
  return collection(firestore, "sharedTrips", tripId, "photos");
}

interface PhotoMetadataPayload {
  id: string;
  itemId: string;
  itemType: string;
  userId: string;
  date: string;
  takenAt?: string;
  location?: { lat: number; lng: number } | null;
}

async function applyRemotePhotoMetadata(tripId: string, tripKey: Uint8Array, remote: SyncedWishDoc): Promise<void> {
  if (remote.deletedAt) {
    // The Firestore doc's plaintext id IS the photoId (no decryption needed
    // to know which local record to remove — see pushPhotoMetadataNow).
    await db.photoMetadata.delete(`${tripId}__${remote.id}`);
    return;
  }
  const decrypted = await decrypt<PhotoMetadataPayload>(remote.encryptedPayload, tripKey);
  if (!decrypted) return;
  await db.photoMetadata.put({
    id: `${tripId}__${decrypted.id}`,
    tripId,
    photoId: decrypted.id,
    itemId: decrypted.itemId,
    itemType: decrypted.itemType,
    userId: decrypted.userId,
    date: decrypted.date,
    takenAt: decrypted.takenAt,
    location: decrypted.location,
    importedAt: Date.now(),
  });
}

async function pullPhotoMetadataForTrip(tripId: string, uid: string, stamps?: StartupStamps): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  const snapshot = await getDocs(photosCol(tripId));
  for (const docSnap of snapshot.docs) {
    stamps?.record("photo", tripId, docSnap.data() as SyncedWishDoc);
    const remote = docSnap.data() as SyncedWishDoc;
    await applyRemotePhotoMetadata(tripId, tripKey, remote);
  }
  stamps?.markPulled("photo", tripId);
}

function subscribeToPhotoMetadataForTrip(tripId: string, uid: string, lost: (why: unknown) => void): Unsubscribe {
  let _key: Uint8Array | null = null;
  return onSnapshot(
    photosCol(tripId),
    async (snapshot) => {
      try {
        if (!_key) _key = await getTripKey(tripId, uid);
        if (!_key) { lost(new Error("no trip key yet")); return; }
        const key = _key;
        for (const change of snapshot.docChanges()) {
          if (change.type === "removed") continue;
          const remote = change.doc.data() as SyncedWishDoc;
          if (seenAtStartup("photo", tripId, remote)) continue; // the download just handled it
          await applyRemotePhotoMetadata(tripId, key, remote);
        }
      } catch (err) {
        console.error("[wish-sync] photo metadata snapshot error:", err);
        _key = null;
        lost(err);
      }
    },
    (err) => { if (!_stopping) { console.error("[wish-sync] photo metadata listener error:", err); lost(err); } }
  );
}

// ==================== PACKING ITEMS ====================

function packingItemsCol(uid: string) {
  return collection(firestore, "users", uid, "packingItems");
}
function packingItemDocRef(uid: string, id: string) {
  return doc(firestore, "users", uid, "packingItems", id);
}

function packingSelectionsCol(tripId: string) {
  return collection(firestore, "sharedTrips", tripId, "packingSelections");
}
function packingSelectionDocRef(tripId: string, id: string) {
  return doc(firestore, "sharedTrips", tripId, "packingSelections", id);
}

/** Strip full/display photos before syncing — only thumbnail (300px) travels.
 *  Legacy `photos` array is also stripped per privacy policy. */
/**
 * shouldApplyRemote for a packing item. Its photos travel as thumbnails only
 * (the apply keeps this browser's display and full sizes) and the legacy
 * `photos` field is never taken from the cloud, so photos are compared by
 * thumbnail; comparing them whole re-applied every item on every load.
 */
function shouldApplyPackingItem(local: PackingItem | undefined, remoteUpdatedAt: string, incoming: PackingItem): boolean {
  const view = (item: PackingItem) => ({
    ...item,
    photos: undefined,
    photoSets: undefined,
    photoThumbnails: (item.photoSets ?? []).map((ps) => ps.thumbnail),
  });
  return shouldApplyRemote(local && view(local), remoteUpdatedAt, view(incoming));
}

function stripPackingPhotos(item: PackingItem): PackingItem {
  const thumbnailOnly = item.photoSets?.map((ps) => ({
    thumbnail: ps.thumbnail,
    display: "",
    full: "",
  }));
  return {
    id: item.id,
    type: item.type,
    name: item.name,
    notes: item.notes,
    category: item.category,
    priority: item.priority,
    price: item.price,
    url: item.url,
    linkedWishIds: item.linkedWishIds,
    linkedParkDataIds: item.linkedParkDataIds,
    reservationTime: item.reservationTime,
    reservationConfirmation: item.reservationConfirmation,
    partySize: item.partySize,
    diningType: item.diningType,
    dietaryNotes: item.dietaryNotes,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    photoSets: thumbnailOnly?.length ? thumbnailOnly : undefined,
  };
}

export async function pushPackingItem(item: PackingItem, uid: string): Promise<void> {
  const key = await getKey(uid);
  const encryptedPayload = await encrypt(stripPackingPhotos(item), key);
  await setDoc(packingItemDocRef(uid, item.id), {
    id: item.id,
    encryptedPayload,
    updatedAt: new Date(item.updatedAt).toISOString(),
  });
}

export async function deletePackingItemRemote(id: string, uid: string): Promise<void> {
  await setDoc(packingItemDocRef(uid, id), {
    id,
    encryptedPayload: "",
    updatedAt: new Date().toISOString(),
    deletedAt: new Date().toISOString(),
  }, { merge: true });
}

export async function pullPackingItems(uid: string, stamps?: Map<string, RemoteStamp>): Promise<void> {
  const key = await getKey(uid);
  const snapshot = await getDocs(packingItemsCol(uid));
  for (const docSnap of snapshot.docs) {
    const remote = docSnap.data() as SyncedWishDoc;
    stamps?.set(remote.id, { updatedAt: remote.updatedAt, deletedAt: remote.deletedAt });
    if (remote.deletedAt) {
      await db.packingItems.delete(remote.id);
      await db.tripPackingSelections.where("itemId").equals(remote.id).delete();
      continue;
    }
    const decrypted = await decrypt<PackingItem>(remote.encryptedPayload, key);
    if (!decrypted) continue;
    const local = await db.packingItems.get(remote.id);
    if (shouldApplyPackingItem(local, remote.updatedAt, decrypted)) {
      // Preserve local full/display photos — remote only carries thumbnails
      const mergedPhotoSets = decrypted.photoSets?.map((remote_set, idx) => ({
        ...remote_set,
        display: local?.photoSets?.[idx]?.display ?? remote_set.display,
        full:    local?.photoSets?.[idx]?.full    ?? remote_set.full,
      }));
      await db.packingItems.put({
        ...decrypted,
        photos:    local?.photos,
        photoSets: mergedPhotoSets?.length ? mergedPhotoSets : decrypted.photoSets,
      });
    }
  }
}

function subscribeToPackingItems(uid: string, pulled?: ReadonlyMap<string, RemoteStamp>): Unsubscribe {
  let _key: Uint8Array | null = null;
  let firstPull = pulled; // only the first snapshot repeats what start-up's download read
  return onSnapshot(
    packingItemsCol(uid),
    async (snapshot) => {
      const seen = firstPull;
      firstPull = undefined;
      try {
        const fresh = snapshot.docChanges().filter((c) => !sameAsPulled(seen, c.doc.data() as SyncedWishDoc));
        if (!fresh.length) return;
        if (!_key) _key = await getKey(uid);
        const key = _key;
        for (const change of fresh) {
          const remote = change.doc.data() as SyncedWishDoc;
          if (change.type === "removed" || remote.deletedAt) {
            await db.packingItems.delete(remote.id);
            await db.tripPackingSelections.where("itemId").equals(remote.id).delete();
            continue;
          }
          const decrypted = await decrypt<PackingItem>(remote.encryptedPayload, key);
          if (!decrypted) continue;
          const local = await db.packingItems.get(remote.id);
          if (shouldApplyPackingItem(local, remote.updatedAt, decrypted)) {
            const mergedPhotoSets = decrypted.photoSets?.map((remote_set, idx) => ({
              ...remote_set,
              display: local?.photoSets?.[idx]?.display ?? remote_set.display,
              full:    local?.photoSets?.[idx]?.full    ?? remote_set.full,
            }));
            await db.packingItems.put({
              ...decrypted,
              photos:    local?.photos,
              photoSets: mergedPhotoSets?.length ? mergedPhotoSets : decrypted.photoSets,
            });
            console.log("[wish-sync] applied packingItem:", decrypted.name);
          }
        }
      } catch (err) {
        console.error("[wish-sync] packingItems snapshot error:", err);
        _key = null;
      }
    },
    (err) => { if (!_stopping) console.error("[wish-sync] packingItems listener error:", err); }
  );
}

export async function pushPackingSelection(sel: TripPackingSelection, uid: string): Promise<void> {
  const tripKey = await getTripKey(sel.tripId, uid);
  if (!tripKey) { console.warn("[wish-sync] pushPackingSelection: no trip key for", sel.tripId); return; }
  // Stamped at push time (not creation) — see TripWishSelection.authorUid docs;
  // owners added on this device get this account's uid (shared/selection-owners.ts).
  const encryptedPayload = await encrypt({ ...sel, owners: stampOwnerAccounts(sel.owners, uid), authorUid: uid }, tripKey);
  await setDoc(packingSelectionDocRef(sel.tripId, sel.id), {
    id: sel.id,
    encryptedPayload,
    updatedAt: new Date().toISOString(),
  });
}

export async function deletePackingSelectionRemote(id: string, uid: string, tripId: string): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  await setDoc(packingSelectionDocRef(tripId, id), {
    id,
    encryptedPayload: "",
    updatedAt: new Date().toISOString(),
    deletedAt: new Date().toISOString(),
  }, { merge: true });
}

async function pullPackingSelectionsForTrip(tripId: string, uid: string, stamps?: StartupStamps): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  const snapshot = await getDocs(packingSelectionsCol(tripId));
  for (const docSnap of snapshot.docs) {
    stamps?.record("packingSelection", tripId, docSnap.data() as SyncedWishDoc);
    const remote = docSnap.data() as SyncedWishDoc;
    if (remote.deletedAt) { await db.tripPackingSelections.delete(remote.id); continue; }
    const raw = await decrypt<TripPackingSelection>(remote.encryptedPayload, tripKey);
    if (!raw) continue;
    const decrypted = await withHouseholdPacked(raw);
    const local = await db.tripPackingSelections.get(remote.id);
    if (shouldApplyRemote(local, remote.updatedAt, decrypted)) {
      await db.tripPackingSelections.put(decrypted);
    }
  }
  stamps?.markPulled("packingSelection", tripId);
}

function subscribeToPackingSelectionsForTrip(tripId: string, uid: string, lost: (why: unknown) => void): Unsubscribe {
  let _key: Uint8Array | null = null;
  return onSnapshot(
    packingSelectionsCol(tripId),
    async (snapshot) => {
      try {
        if (!_key) _key = await getTripKey(tripId, uid);
        if (!_key) { lost(new Error("no trip key yet")); return; }
        const key = _key;
        for (const change of snapshot.docChanges()) {
          const remote = change.doc.data() as SyncedWishDoc;
          if (change.type !== "removed" && seenAtStartup("packingSelection", tripId, remote)) continue; // the download just handled it
          if (change.type === "removed" || remote.deletedAt) {
            await db.tripPackingSelections.delete(remote.id); continue;
          }
          const raw = await decrypt<TripPackingSelection>(remote.encryptedPayload, key);
          if (!raw) continue;
          const decrypted = await withHouseholdPacked(raw);
          const local = await db.tripPackingSelections.get(remote.id);
          if (shouldApplyRemote(local, remote.updatedAt, decrypted)) {
            await db.tripPackingSelections.put(decrypted);
          }
        }
      } catch (err) {
        console.error("[wish-sync] packingSelections snapshot error:", err);
        _key = null;
        lost(err);
      }
    },
    (err) => { if (!_stopping) { console.error("[wish-sync] packingSelections listener error:", err); lost(err); } }
  );
}

// ==================== TRIP PACKING ITEM CONTENT MIRROR ====================
// Same rationale as the wish mirror above — packingSelections is only a
// reference (itemId); the actual item lives in users/{uid}/packingItems,
// readable only by its creator. This is a per-trip copy encrypted with the
// trip key. Reuses stripPackingPhotos — thumbnail only, same as the
// account-level push.

function packingItemMirrorCol(tripId: string) {
  return collection(firestore, "sharedTrips", tripId, "packingItems");
}
function packingItemMirrorDocRef(tripId: string, itemId: string) {
  return doc(firestore, "sharedTrips", tripId, "packingItems", itemId);
}

export async function pushPackingItemMirror(tripId: string, item: PackingItem, uid: string): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) { console.warn("[wish-sync] pushPackingItemMirror: no trip key for", tripId); return; }
  const encryptedPayload = await encrypt(stripPackingPhotos(item), tripKey);
  await setDoc(packingItemMirrorDocRef(tripId, item.id), {
    id: item.id,
    encryptedPayload,
    updatedAt: new Date(item.updatedAt).toISOString(),
  });
}

export async function deletePackingItemMirrorRemote(tripId: string, itemId: string, uid: string): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  await setDoc(packingItemMirrorDocRef(tripId, itemId), {
    id: itemId,
    encryptedPayload: "",
    updatedAt: new Date().toISOString(),
    deletedAt: new Date().toISOString(),
  }, { merge: true });
}

async function pullPackingItemMirrorForTrip(tripId: string, uid: string, stamps?: StartupStamps): Promise<void> {
  const tripKey = await getTripKey(tripId, uid);
  if (!tripKey) return;
  const snapshot = await getDocs(packingItemMirrorCol(tripId));
  for (const docSnap of snapshot.docs) {
    stamps?.record("packingMirror", tripId, docSnap.data() as SyncedWishDoc);
    const remote = docSnap.data() as SyncedWishDoc;
    if (remote.deletedAt) continue; // see wish mirror note — not a real delete signal
    const decrypted = await decrypt<PackingItem>(remote.encryptedPayload, tripKey);
    if (!decrypted) continue;
    const local = await db.packingItems.get(remote.id);
    // Never an older edit than this browser's: a mirror pushed late from an old copy (isOlderEdit)
    if (shouldApplyPackingItem(local, remote.updatedAt, decrypted) && !isOlderEdit(decrypted, local)) {
      const mergedPhotoSets = decrypted.photoSets?.map((remote_set, idx) => ({
        ...remote_set,
        display: local?.photoSets?.[idx]?.display ?? remote_set.display,
        full:    local?.photoSets?.[idx]?.full    ?? remote_set.full,
      }));
      await db.packingItems.put({
        ...decrypted,
        photos:    local?.photos,
        photoSets: mergedPhotoSets?.length ? mergedPhotoSets : decrypted.photoSets,
      });
    }
  }
  stamps?.markPulled("packingMirror", tripId);
}

function subscribeToPackingItemMirrorForTrip(tripId: string, uid: string, lost: (why: unknown) => void): Unsubscribe {
  let _key: Uint8Array | null = null;
  return onSnapshot(
    packingItemMirrorCol(tripId),
    async (snapshot) => {
      try {
        if (!_key) _key = await getTripKey(tripId, uid);
        if (!_key) { lost(new Error("no trip key yet")); return; }
        const key = _key;
        for (const change of snapshot.docChanges()) {
          const remote = change.doc.data() as SyncedWishDoc;
          if (change.type !== "removed" && seenAtStartup("packingMirror", tripId, remote)) continue; // the download just handled it
          if (change.type === "removed" || remote.deletedAt) continue;
          const decrypted = await decrypt<PackingItem>(remote.encryptedPayload, key);
          if (!decrypted) continue;
          const local = await db.packingItems.get(remote.id);
          if (shouldApplyPackingItem(local, remote.updatedAt, decrypted) && !isOlderEdit(decrypted, local)) {
            const mergedPhotoSets = decrypted.photoSets?.map((remote_set, idx) => ({
              ...remote_set,
              display: local?.photoSets?.[idx]?.display ?? remote_set.display,
              full:    local?.photoSets?.[idx]?.full    ?? remote_set.full,
            }));
            await db.packingItems.put({
              ...decrypted,
              photos:    local?.photos,
              photoSets: mergedPhotoSets?.length ? mergedPhotoSets : decrypted.photoSets,
            });
          }
        }
      } catch (err) {
        console.error("[wish-sync] packingItem mirror snapshot error:", err);
        _key = null;
        lost(err);
      }
    },
    (err) => { if (!_stopping) { console.error("[wish-sync] packingItem mirror listener error:", err); lost(err); } }
  );
}

// ==================== MARK PENDING ====================

/**
 * Mark a wish as needing sync. Call this alongside every local Dexie write
 * so the flush queue picks it up on next sync cycle.
 */
export async function markWishPending(wishId: string): Promise<void> {
  await db.wishes.update(wishId, { pendingSync: 1 } as Partial<Wish>);
}

// ==================== SYNC ENGINE ====================

let _unsubscribeWishes:          Unsubscribe | null = null;
let _unsubscribeSharedTrips:     Unsubscribe | null = null;
let _unsubscribePackingItems:    Unsubscribe | null = null;
let _unsubscribeTripUsers:       Unsubscribe | null = null;
let _stopping = false; // suppresses permission-denied errors during intentional sign-out
// What this start-up's downloads saw (startup-stamps.ts): decides what to upload, and lets the
// listeners' first snapshot skip records the download has just handled
let _stamps: StartupStamps | null = null;
const seenAtStartup = (kind: StampKind, tripId: string, remote: SyncedWishDoc | SyncedTripDoc) =>
  _stamps?.alreadySeen(kind, tripId, remote) ?? false;

/** Pull wishSelections/packingSelections/dayItems and their content mirrors
 *  for a known set of trips. Used by startSync (after pullSharedTrips
 *  resolves membership) and by AppInit's focus-pull (which already knows
 *  the locally cached trip ids). */
export async function pullAllTripContent(uid: string, tripIds: string[], stamps?: StartupStamps): Promise<void> {
  await Promise.allSettled(
    tripIds.flatMap((tripId) => [
      pullWishSelectionsForTrip(tripId, uid, stamps),
      pullPackingSelectionsForTrip(tripId, uid, stamps),
      pullDayItemsForTrip(tripId, uid, stamps),
      pullWishMirrorForTrip(tripId, uid, stamps),
      pullPackingItemMirrorForTrip(tripId, uid, stamps),
      pullTrailsForTrip(tripId, uid, stamps),
      pullPhotoMetadataForTrip(tripId, uid, stamps),
      pullCompletionsForTrip(tripId, uid, stamps),
    ])
  );
}

/**
 * Pull + self-heal-push + subscribe to every shared trip this uid belongs
 * to. This is the trip-collaboration half of sync — it works for ANY
 * signed-in identity (Apple, Google, email link, or bare anonymous), unlike
 * the account catalog below which stays Apple-only. Shared between
 * startSync() (full) and startCollaboratorSync() (trip content only, for
 * non-Apple members participating in someone else's trip).
 */
async function startTripCollaboration(uid: string, canOwnTrips: boolean, onPulled?: () => void): Promise<void> {
  const stamps = new StartupStamps();
  _stamps = stamps;
  const tripIds = await pullSharedTrips(uid, stamps).catch((err) => {
    console.error("[wish-sync] pullSharedTrips failed:", err);
    return [] as string[];
  });
  profileStep("trips download");
  // Ticks made without Cloud Sync become this account's before anything is worked out
  await claimLocalTicks(uid).catch((err) => console.error("[wish-sync] claiming local ticks failed:", err));
  const pullContent = await Promise.allSettled([pullAllTripContent(uid, tripIds, stamps)]);
  console.log("[wish-sync] pull — sharedTrips:", tripIds.length, "content:", pullContent[0].status);
  profileStep("trip content download");
  // Once per account: the old shared ticks this device sees become this account's records
  await carryOverTicks(uid, { once: true }).catch((err) => console.error("[wish-sync] carrying ticks over failed:", err));
  onPulled?.();

  // Push what the cloud lacks or has older (made offline, or a push that
  // failed), not everything: re-pushing every record took 13 s of each load
  // for 9 trips (752 uploads), and a pushed copy stamps itself newest, over
  // edits made on Pal. The rule is Pal's too (shouldPushAtStartup in
  // shared/sync-helpers.ts, via startup-stamps.ts); a download that failed
  // pushes nothing of its kind until the next start.
  // A trip missing `members` predates this sync model — create it fresh
  // (generates its key + owner membership) instead of pushing content-only.
  // Only an Apple-signed-in account may own a trip (see auth.ts): a guest or
  // anonymous session pushes content for trips it already belongs to, but
  // never uploads its own local trips as new shared trips — otherwise every
  // device that turned sync on before signing in with Apple left behind a
  // cloud copy owned by a throwaway anonymous account. For a non-owner the
  // remaining pushes fail safely (permission-denied, caught below).
  const [trips, selections, dayItems, packingSelections, wishes, packingItems, myCompletions] = await Promise.all([
    db.trips.toArray(),
    db.tripWishSelections.toArray(),
    db.dayItems.toArray(),
    db.tripPackingSelections.toArray(),
    db.wishes.toArray(),
    db.packingItems.toArray(),
    db.completions.where("authorUid").equals(uid).toArray(),
  ]);
  const wishById = new Map(wishes.map(w => [w.id, w]));
  const packingItemById = new Map(packingItems.map(p => [p.id, p]));

  const due = (kind: StampKind, tripId: string, id: string, updatedAt: number | string | undefined) =>
    stamps.shouldPush(kind, tripId, id, updatedAt);
  const dueSelections = selections.filter(s => due("selection", s.tripId, s.id, s.updatedAt));
  const dueDayItems = dayItems.filter(d => due("dayItem", d.tripId, d.id, d.updatedAt));
  const duePackingSelections = packingSelections.filter(ps => due("packingSelection", ps.tripId, ps.id, ps.updatedAt));
  const dueCompletions = myCompletions.filter(c => due("completion", c.tripId, c.id, c.updatedAt));
  const tripPushes = trips.flatMap(t => {
    if (t.members?.[uid]) return due("trip", t.id, t.id, t.updatedAt) ? [pushTrip(t, uid)] : [];
    // Never uploaded, or uploaded under a different identity on this device
    // (e.g. an anonymous session before signing in with Apple). Claiming it
    // only succeeds when no cloud copy exists: Firestore rules refuse to
    // overwrite a trip someone else owns, so a trip you were removed from is
    // never re-created as yours.
    return canOwnTrips ? [createSharedTrip(t, uid)] : [];
  });
  const wishMirrors = selections.flatMap(s => {
    const wish = wishById.get(s.wishId);
    return wish && due("wishMirror", s.tripId, wish.id, wish.updatedAt) ? [pushWishMirror(s.tripId, wish, uid)] : [];
  });
  const packingMirrors = packingSelections.flatMap(ps => {
    const item = packingItemById.get(ps.itemId);
    return item && due("packingMirror", ps.tripId, item.id, item.updatedAt) ? [pushPackingItemMirror(ps.tripId, item, uid)] : [];
  });
  await Promise.allSettled([
    ...tripPushes,
    ...dueSelections.map(s => pushSelection(s, uid)),
    ...wishMirrors,
    ...dueDayItems.map(d => pushDayItem(d, uid)),
    ...duePackingSelections.map(ps => pushPackingSelection(ps, uid)),
    ...packingMirrors,
    ...dueCompletions.map((c) => pushCompletion(c, uid)),
  ]);
  console.log(`[wish-sync] pushed ${tripPushes.length} of ${trips.length} trips, ${dueSelections.length} of ${selections.length} selections (${wishMirrors.length} wish mirrors), ${dueDayItems.length} of ${dayItems.length} dayItems, ${duePackingSelections.length} of ${packingSelections.length} packingSelections (${packingMirrors.length} mirrors), ${dueCompletions.length} of ${myCompletions.length} completions`);
  profileStep("trip content upload");

  // subscribeToSharedTrips manages per-trip content listeners (selections,
  // day items, mirrors) internally as this account's membership changes.
  _unsubscribeSharedTrips = subscribeToSharedTrips(uid);
}

/**
 * Start the FULL sync engine — this account's own wish/packing catalog
 * (Apple-only) plus every shared trip it belongs to. Safe to call multiple
 * times — tears down previous listeners first.
 */
export interface StartSyncOptions {
  /** Called once this account's trips have been downloaded (before the
   *  slower upload sweep), so the UI can stop showing "Restoring…". */
  onPulled?: () => void;
}

export async function startSync(options: StartSyncOptions = {}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !isSyncEnabled(user)) {
    console.log("[wish-sync] startSync skipped — no sync-enabled user");
    return;
  }

  const uid = user.uid;
  console.log("[wish-sync] startSync starting for uid tail:", uid.slice(-8));

  stopSync();
  profileStart();

  // Push what the cloud lacks or has older (items made while sync was off,
  // edits a failed push left behind), not everything: the cloud's stamp is
  // the push time, so re-pushing every copy made this browser's copies the
  // newest everywhere, over edits made in Pal and over its deletions (the
  // rule is shared with Pal: shouldPushAtStartup in shared/sync-helpers.ts).
  // A pull that failed records no stamps, so nothing of that kind is pushed.
  const wishStamps = new Map<string, RemoteStamp>();
  const packingStamps = new Map<string, RemoteStamp>();
  const userStamps = new Map<string, RemoteStamp>();
  const [pullW, pullPI, pullU] = await Promise.allSettled([
    pullWishes(uid, wishStamps), pullPackingItems(uid, packingStamps), pullTripUsers(uid, userStamps),
  ]);
  console.log("[wish-sync] pull — wishes:", pullW.status, "packingItems:", pullPI.status, "tripUsers:", pullU.status);
  profileStep("catalog download");

  const [allWishes, allPacking, allUsers] = await Promise.all([
    db.wishes.toArray(), db.packingItems.toArray(), db.users.toArray(),
  ]);
  const wishes = pullW.status === "fulfilled" ? allWishes.filter(w => shouldPushAtStartup(w.updatedAt, wishStamps.get(w.id))) : [];
  const packingItems = pullPI.status === "fulfilled" ? allPacking.filter(p => shouldPushAtStartup(p.updatedAt, packingStamps.get(p.id))) : [];
  const tripUsers = pullU.status === "fulfilled" ? allUsers.filter(u => shouldPushAtStartup(u.updatedAt, userStamps.get(u.id))) : [];
  await Promise.allSettled([
    ...wishes.map(w => pushWish(w, uid)),
    ...packingItems.map(p => pushPackingItem(p, uid)),
    ...tripUsers.map(u => pushTripUser(u, uid)),
  ]);
  console.log(`[wish-sync] pushed ${wishes.length} of ${allWishes.length} wishes, ${packingItems.length} of ${allPacking.length} packingItems, ${tripUsers.length} of ${allUsers.length} tripUsers`);
  profileStep("catalog upload");

  await startTripCollaboration(uid, true, options.onPulled);

  // The collection runs on its own: its first download can take a while (lib/collection-cloud.ts)
  if (COLLECTIONS_AVAILABLE) startCollectionSync(uid).catch((err) => console.error("[wish-sync] collection sync failed:", err));

  // Each listener's first snapshot skips what its download just handled (only a download that finished)
  const ifPulled = (r: PromiseSettledResult<unknown>, stamps: Map<string, RemoteStamp>) => (r.status === "fulfilled" ? stamps : undefined);
  _unsubscribeWishes       = subscribeToWishes(uid, ifPulled(pullW, wishStamps));
  _unsubscribePackingItems = subscribeToPackingItems(uid, ifPulled(pullPI, packingStamps));
  _unsubscribeTripUsers    = subscribeToTripUsers(uid, ifPulled(pullU, userStamps));
  console.log("[wish-sync] all listeners started");
  profileDone();
}

/**
 * Start sync for a non-Apple collaborator (Google, email link, or a bare
 * anonymous session) — shared-trip content only, never this account's own
 * wish/packing catalog. If this account IS Apple-verified, defers entirely
 * to startSync(), which already covers everything here.
 */
export async function startCollaboratorSync(options: StartSyncOptions = {}): Promise<void> {
  const user = auth.currentUser;
  if (!user) {
    console.log("[wish-sync] startCollaboratorSync skipped — no user");
    return;
  }
  if (isSyncEnabled(user)) {
    await startSync(options);
    return;
  }

  console.log("[wish-sync] startCollaboratorSync starting for uid tail:", user.uid.slice(-8));
  stopSync();
  await startTripCollaboration(user.uid, false, options.onPulled);
  console.log("[wish-sync] collaborator listeners started");
}

export function stopSync(): void {
  _stopping = true;
  _unsubscribeWishes?.();         _unsubscribeWishes         = null;
  _unsubscribeSharedTrips?.();    _unsubscribeSharedTrips    = null;
  _unsubscribePackingItems?.();   _unsubscribePackingItems   = null;
  _unsubscribeTripUsers?.();      _unsubscribeTripUsers      = null;
  unsubscribeAllTripContent();
  stopCollectionSync();
  _stamps = null;
  // Reset after a tick — any pending error callbacks will have fired by then
  setTimeout(() => { _stopping = false; }, 500);
}
