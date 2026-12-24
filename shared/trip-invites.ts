// ==================== TRIP INVITES AND MEMBERS ====================
// Collaborate, in both apps (docs/pal-2.0-design.md §6): an invite link, the
// secret in it, and who is on a trip. Each app does its own Firestore reads
// and writes (the Planner's src/lib/wish-sync.ts, Pal's utils/TripMembers.ts).
//
// The trip's key is wrapped with a secret that is only ever in the link's
// fragment: it's never written to Firestore, and a browser doesn't send it.
//
// Copied into parqwish-planner/shared/: change both.

import { deriveKey, generateRandomKey, toBase64, unwrapKey, wrapKey } from "./sync/crypto";
import type { TripMember, TripMemberRole } from "./types/trip";

/** What someone can be invited as; a trip has one owner, who made it. */
export type InviteRole = Exclude<TripMemberRole, "owner">;

/** Where invite links open: the Planner, and Pal on an iPhone that has it. */
export const INVITE_ORIGIN = "https://app.parqwish.com";

// ==================== THE LINK ====================

export interface InviteLink {
  tripId: string;
  inviteId: string;
  secret: string;
}

export function inviteUrl(link: InviteLink, origin: string = INVITE_ORIGIN): string {
  const part = (name: string, value: string) => `${name}=${encodeURIComponent(value)}`;
  return `${origin}/join#${part("trip", link.tripId)}&${part("invite", link.inviteId)}&${part("secret", link.secret)}`;
}

const decoded = (value: string): string | null => {
  try { return decodeURIComponent(value); } catch { return null; }
};
/** A Firestore document id: no slash, so a made-up link can't point anywhere else. */
const isDocId = (value: string | null): value is string => !!value && /^[A-Za-z0-9_-]{1,128}$/.test(value);

/** The invite in a link, or in a message with one pasted whole; null when there isn't one. */
export function parseInviteLink(text: string | null | undefined): InviteLink | null {
  const fragment = text?.match(/\/join\/?(?:\?[^#\s]*)?#([^\s<>"]+)/)?.[1];
  if (!fragment) return null;
  const parts = new Map(fragment.split("&").map((p): [string, string | null] => {
    const at = p.indexOf("=");
    return at < 0 ? [p, null] : [p.slice(0, at), decoded(p.slice(at + 1))];
  }));
  const [tripId, inviteId] = [parts.get("trip") ?? null, parts.get("invite") ?? null];
  const secret = parts.get("secret")?.match(/^[A-Za-z0-9_-]+/)?.[0]; // a sentence's full stop isn't part of it
  return isDocId(tripId) && isDocId(inviteId) && secret ? { tripId, inviteId, secret } : null;
}

// ==================== THE SECRET ====================

/** A new link secret, and the trip's key wrapped with it for the invite document. */
export async function sealInvite(tripKey: Uint8Array): Promise<{ secret: string; wrappedKey: string }> {
  const secret = toBase64(generateRandomKey()).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { secret, wrappedKey: await wrapKey(tripKey, await deriveKey(secret)) };
}

/** The trip's key, from the invite document and the link's secret; null when they don't match. */
export async function openInvite(wrappedKey: string, secret: string): Promise<Uint8Array | null> {
  return unwrapKey(wrappedKey, await deriveKey(secret));
}

// ==================== MEMBERS ====================

export type TripMembers = Record<string, TripMember>;

export const ROLE_LABELS: Record<TripMemberRole, string> = { owner: "Owner", editor: "Editor", viewer: "Viewer" };

export const ROLE_DETAILS: Record<InviteRole, string> = {
  editor: "Can add, edit, and check off items. Trip dates and travel details stay owner-only.",
  viewer: "Can view everything but can't make changes.",
};

/** Everyone on the trip: its owner first, then in the order they joined. */
export function memberList(members: TripMembers): Array<[string, TripMember]> {
  return Object.entries(members).sort(([, a], [, b]) =>
    a.role === "owner" ? -1 : b.role === "owner" ? 1 : a.joinedAt.localeCompare(b.joinedAt));
}

export function memberLabel(members: TripMembers, uid: string, me: string | null | undefined): string {
  return uid === me ? "You" : members[uid]?.displayName || `…${uid.slice(-8)}`;
}

/** A member's family on the trip (TripMember.household): who else is in it, and those they could join. */
export interface MemberFamily {
  /** "" when they head their own family, else the uid of the family's first account */
  value: string;
  /** The others in their family */
  with: string[];
  options: Array<{ value: string; label: string }>;
}

export function memberFamily(members: TripMembers, uid: string, me: string | null | undefined): MemberFamily {
  const headOf = (id: string) => members[id]?.household ?? id;
  const accountsIn = (head: string) => Object.keys(members).filter((id) => headOf(id) === head);
  const label = (ids: string[]) => `Same family as ${ids.map((id) => memberLabel(members, id, me)).join(", ")}`;
  const mine = headOf(uid);
  const others = accountsIn(mine).filter((id) => id !== uid);
  const heads = [...new Set(Object.keys(members).map(headOf))];
  const joinable = heads.filter((h) => h !== mine && h !== uid).map((h) => ({ value: h, label: label(accountsIn(h)) }));
  const current = mine === uid ? [] : [{ value: mine, label: label(others) }];
  return {
    value: mine === uid ? "" : mine,
    with: others.map((id) => memberLabel(members, id, me)),
    options: [{ value: "", label: "Own family" }, ...current, ...joinable],
  };
}
