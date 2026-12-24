"use client";

// ==================== ENSEMBLES: STORE AND CLOUD SYNC ====================
// Every ensemble write goes through here, so Cloud Sync hears of it:
// users/{uid}/ensembles/{id}, encrypted with the account key. What wins, what
// a start sends and what a delete made offline does are the rules Pal shares
// (@shared/ensembles). wish-sync's startSync starts this for an account with
// its own catalog in the cloud, and stopSync stops it.

import { collection, doc, getDocsFromServer, getFirestore, onSnapshot, setDoc, type Unsubscribe } from "firebase/firestore";
import app from "./firebase";
import db, { type Ensemble } from "./db";
import { decrypt, deriveKey, encrypt } from "@shared/sync/crypto";
import type { SyncedWishDoc } from "@shared/sync/firestore-schema";
import type { RemoteStamp } from "@shared/sync-helpers";
import {
  deleteStillStands, ENSEMBLES_COLLECTION, ensembleForCloud, ensembleFromCloud, ensembleStamp, ensembleStartupPlan, reassignEnsembles,
  type PendingEnsembleDeletes,
} from "@shared/ensembles";

const firestore = getFirestore(app);
const PENDING_KEY = "parqwish-ensemble-deletes";

const ensemblesCol = (uid: string) => collection(firestore, "users", uid, ENSEMBLES_COLLECTION);
const ensembleDoc = (uid: string, id: string) => doc(firestore, "users", uid, ENSEMBLES_COLLECTION, id);

/** The account being synced; null while sync is off. */
let _running: { uid: string; key: Uint8Array } | null = null;
let _unsubscribe: Unsubscribe | null = null;
/** Bumped by every start and stop, so a start still downloading when sync stops goes no further. */
let _run = 0;

// ==================== DELETES WAITING TO GO UP ====================

function readPending(): PendingEnsembleDeletes {
  try {
    return JSON.parse(localStorage.getItem(PENDING_KEY) ?? "{}") as PendingEnsembleDeletes;
  } catch (err) {
    console.error("[ensembles] the waiting deletes couldn't be read:", err);
    return {};
  }
}

function updatePending(change: (pending: PendingEnsembleDeletes) => void): void {
  const pending = readPending();
  change(pending);
  try { localStorage.setItem(PENDING_KEY, JSON.stringify(pending)); } catch (err) {
    console.error("[ensembles] the waiting deletes couldn't be saved:", err);
  }
}

const settle = (ids: readonly string[]) => { if (ids.length) updatePending((p) => ids.forEach((id) => { delete p[id]; })); };

// ==================== PUSH ====================

async function pushSaved(ensembles: readonly Ensemble[]): Promise<void> {
  const run = _running;
  if (!run) return;
  const results = await Promise.allSettled(ensembles.map(async (e) => {
    const encryptedPayload = await encrypt(ensembleForCloud(e), run.key);
    await setDoc(ensembleDoc(run.uid, e.id), { id: e.id, encryptedPayload, updatedAt: ensembleStamp(e) } satisfies SyncedWishDoc);
  }));
  const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed) console.error("[ensembles] push failed (tried again at the next start):", failed.reason);
}

async function pushDeleted(ids: readonly string[]): Promise<void> {
  const run = _running;
  if (!run) return;
  const pending = readPending();
  await Promise.all(ids.map(async (id) => {
    const at = new Date(pending[id] ?? Date.now()).toISOString();
    try {
      await setDoc(ensembleDoc(run.uid, id), { id, encryptedPayload: "", updatedAt: at, deletedAt: at } satisfies SyncedWishDoc);
      settle([id]);
    } catch (err) {
      console.error("[ensembles] delete failed (tried again at the next start):", err);
    }
  }));
}

// ==================== WRITES ====================

export async function saveEnsembles(ensembles: readonly Ensemble[]): Promise<void> {
  if (!ensembles.length) return;
  await db.ensembles.bulkPut([...ensembles]);
  settle(ensembles.map((e) => e.id)); // one put back (an imported file) is no longer deleted
  void pushSaved(ensembles);
}

export async function removeEnsemble(id: string): Promise<void> {
  updatePending((p) => { p[id] = Date.now(); });
  await db.ensembles.delete(id);
  void pushDeleted([id]);
}

/** A removed Trip User's ensembles become the primary user's. */
export async function handOverEnsembles(removedUserId: string): Promise<void> {
  await saveEnsembles(reassignEnsembles(await db.ensembles.toArray(), removedUserId, Date.now()));
}

// ==================== APPLY ====================

/** One cloud document; one deleted here with its delete still to go up is left deleted. */
async function applyDoc(remote: SyncedWishDoc, key: Uint8Array): Promise<void> {
  if (remote.deletedAt) { await db.ensembles.delete(remote.id); return; }
  if (deleteStillStands(readPending()[remote.id], remote)) return;
  const incoming = await decrypt<Ensemble>(remote.encryptedPayload, key);
  if (!incoming) throw new Error(`couldn't decrypt ensemble ${remote.id}`);
  await db.transaction("rw", db.ensembles, async () => {
    const next = ensembleFromCloud(incoming, await db.ensembles.get(remote.id));
    if (next) await db.ensembles.put(next);
  });
}

/** One that can't be read is logged and skipped, so it doesn't stop the rest. */
async function applyDocs(docs: readonly SyncedWishDoc[], key: Uint8Array): Promise<void> {
  for (const remote of docs) {
    try { await applyDoc(remote, key); } catch (err) { console.error("[ensembles] a cloud copy couldn't be applied:", err); }
  }
}

// ==================== START AND STOP ====================

export async function startEnsembleSync(uid: string): Promise<void> {
  if (!uid) throw new Error("[ensembles] startEnsembleSync needs an account");
  stopEnsembleSync();
  const run = _run;
  const key = await deriveKey(uid);
  // From the server, not an empty cache: offline must not read as "the cloud has none"
  const snapshot = await getDocsFromServer(ensemblesCol(uid));
  if (run !== _run) return;
  _running = { uid, key };
  const docs = snapshot.docs.map((d) => d.data() as SyncedWishDoc);
  await applyDocs(docs, key);
  const stamps = new Map<string, RemoteStamp>(docs.map((d) => [d.id, { updatedAt: d.updatedAt, deletedAt: d.deletedAt }]));
  const plan = ensembleStartupPlan(await db.ensembles.toArray(), stamps, readPending());
  if (run !== _run) return;
  settle(plan.settled);
  await Promise.all([pushSaved(plan.save), pushDeleted(plan.delete)]);
  if (run !== _run) return;
  console.log(`[ensembles] pulled ${docs.length}, pushed ${plan.save.length} and ${plan.delete.length} deletes`);
  _unsubscribe = onSnapshot(ensemblesCol(uid), (snap) => {
    // "removed" means a document left the query, not a deletion (deletions are tombstones)
    void applyDocs(snap.docChanges().filter((c) => c.type !== "removed").map((c) => c.doc.data() as SyncedWishDoc), key);
  }, (err) => { if (run === _run) console.error("[ensembles] listener error:", err); });
}

export function stopEnsembleSync(): void {
  _run++;
  _unsubscribe?.();
  _unsubscribe = null;
  _running = null;
}
