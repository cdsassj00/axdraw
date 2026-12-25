/**
 * What this person may delete from the server, and deleting it.
 *
 * Holding a link proves nothing — everyone it was sent to holds it. Creating a
 * drawing therefore also creates an owner key (crypto.ts), kept here for share
 * links and in recentRooms.ts for live rooms, and carried along by the account.
 */

import { API_BASE } from "./share";

export type DrawingKind = "share" | "room";
export type RoomState = "open" | "held" | "deleted";

/** …/#delete=share,<id>,<owner key> — what the AI tools hand to whoever asked. */
export const DELETE_HASH = /^#delete=(share|room),([A-Za-z0-9]+),([A-Za-z0-9_-]{43})$/;

export interface OwnedShare {
  id: string;
  /** Owner key. Empty once deleted. */
  owner: string;
  name: string;
  created: number;
  /** Deleted from the server; kept as a marker so that other devices learn of it. */
  deleted?: boolean;
}

const SHARES_KEY = "axdraw:shares";
const MAX_SHARES = 300;
/** Fired on window whenever the list changes, so the account copy can follow. */
export const SHARES_CHANGED = "axdraw:shares-changed";

/** Every entry, removal markers included — what the account copy holds. */
export function allOwnedShares(): OwnedShare[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(SHARES_KEY) ?? "[]") as OwnedShare[];
    return Array.isArray(parsed) ? parsed.filter((share) => typeof share?.id === "string" && typeof share.owner === "string") : [];
  } catch {
    return [];
  }
}

function write(shares: OwnedShare[], announce = true): void {
  try {
    localStorage.setItem(SHARES_KEY, JSON.stringify(shares.sort((a, b) => b.created - a.created).slice(0, MAX_SHARES)));
  } catch {
    // Quota: the link itself still works; only deleting it from here will not.
  }
  if (announce) window.dispatchEvent(new Event(SHARES_CHANGED));
}

/** Share links made here or on another device of this account, newest first. */
export function ownedShares(): OwnedShare[] {
  return allOwnedShares().filter((share) => !share.deleted);
}

export function rememberShare(share: OwnedShare): void {
  write([share, ...allOwnedShares()]);
}

function markShareDeleted(id: string): void {
  write(allOwnedShares().map((share) => (share.id === id ? { ...share, owner: "", deleted: true } : share)));
}

/** Folds another device's list into this one. Deleted anywhere is deleted. */
export function mergeOwnedShares(remote: unknown): void {
  if (!Array.isArray(remote)) return;
  const merged = new Map(allOwnedShares().map((share) => [share.id, share]));
  for (const share of remote as OwnedShare[]) {
    if (typeof share?.id !== "string" || typeof share.owner !== "string") continue;
    if (!merged.has(share.id) || share.deleted) merged.set(share.id, share);
  }
  write([...merged.values()], false);
}

/** Empties the list on this device (logging out of a shared computer). */
export function clearOwnedShares(): void {
  write([], false);
}

/** Deletes a drawing from the server for everyone. Rejects if it is still there. */
export async function deleteDrawing(kind: DrawingKind, id: string, ownerKey: string): Promise<void> {
  const response = await fetch(`${API_BASE}/api/${kind === "share" ? "scenes" : "rooms"}/${id}`, {
    method: "DELETE",
    headers: { "x-owner-key": ownerKey },
  }).catch(() => null);
  // 404: already gone, or never saved. Either way there is nothing left.
  if (response && (response.ok || response.status === 404)) {
    if (kind === "share") markShareDeleted(id);
    return;
  }
  throw new Error(response?.status === 403 ? "This delete link does not belong to the drawing" : "Could not delete it from the server — try again in a moment");
}

/** Whether a room can still be used. null when that cannot be told. */
export async function roomState(id: string): Promise<RoomState | null> {
  try {
    const response = await fetch(`${API_BASE}/api/rooms/${id}`, { cache: "no-store" });
    return response.ok ? ((await response.json()) as { state: RoomState }).state : null;
  } catch {
    return null;
  }
}
