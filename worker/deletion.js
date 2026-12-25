/**
 * Deleting a drawing for good.
 *
 * Having a link has never meant owning the drawing: a class of thirty has it.
 * So whoever creates a drawing also makes an owner key, which is not part of
 * the link. The server keeps only its SHA-256 and deletes for nobody else.
 *
 *   POST   /api/scenes            x-owner-proof: sha256(key)  → { id, owned }
 *   DELETE /api/scenes/:id        x-owner-key: key            → { ok, erased }
 *   POST   /api/rooms/:id/owner   x-owner-proof               → before first use
 *   GET    /api/rooms/:id                                     → { state }
 *   DELETE /api/rooms/:id         x-owner-key                 → { ok, erased }
 *   POST   /api/operator/drawings (Bearer OPERATOR_TOKEN)     → see operate()
 *
 * Drawings made before owner keys existed have no owner on record, and a link
 * cannot prove one. Those go through the operator: hold first (the link stops
 * working, nothing is lost), erase once nobody has objected.
 *
 * Erasing leaves a marker with the id, the time and the owner's proof. It is
 * what stops an open browser, an old page or a lagging KV copy from bringing
 * the drawing back, and it holds nothing of the drawing.
 */

import { dropRoomCodes } from "./codes.js";
import { listAll, sameDigest, sha256Hex } from "./util.js";

const PROOF = /^[0-9a-f]{64}$/;
const OWNER_KEY = /^[A-Za-z0-9_-]{43}$/;
/** How long a held drawing waits for its owner to object. */
export const OBJECTION_MS = 14 * 24 * 60 * 60 * 1000;
/** WebSocket close code telling an open page that the room is gone. */
export const CLOSED_GONE = 4410;

export function proofFrom(request) {
  const proof = request.headers.get("x-owner-proof") ?? "";
  return PROOF.test(proof) ? proof : null;
}

export function ownerKeyFrom(request) {
  return request.headers.get("x-owner-key") ?? "";
}

export async function isOwner(recorded, key) {
  return Boolean(recorded) && OWNER_KEY.test(key) && sameDigest(recorded, await sha256Hex(key));
}

/** Storage hiccups are short; giving up on the first would leave copies behind. */
async function persist(task) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await task();
    } catch (error) {
      if (attempt >= 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
    }
  }
}

async function dropObjects(bucket, keys) {
  for (let i = 0; i < keys.length; i += 1000) await persist(() => bucket.delete(keys.slice(i, i + 1000)));
}

/* ------------------------------------------------------------ shares */

const shareMarker = (id) => `deleted/share/${id}`;

/** null while the share may be opened, otherwise { state, at, owner }. */
export async function shareGone(env, id) {
  if (!env.ROOM_SCENES) return null;
  const marker = await env.ROOM_SCENES.head(shareMarker(id));
  return marker ? { ...marker.customMetadata, at: Number(marker.customMetadata?.at) } : null;
}

async function markShare(env, id, state, owner) {
  const customMetadata = { state, at: String(Date.now()), ...(owner ? { owner } : {}) };
  await persist(() => env.ROOM_SCENES.put(shareMarker(id), "", { customMetadata }));
}

async function findShare(env, id) {
  const [gone, object] = await Promise.all([shareGone(env, id), env.ROOM_SCENES.head(`share/${id}`)]);
  const old = !object && (await env.SCENES.get(id, { type: "stream" }));
  if (old) await old.cancel();
  return {
    gone,
    exists: Boolean(object || old),
    owner: object?.customMetadata?.owner ?? gone?.owner ?? null,
    saved: object?.uploaded ?? null,
  };
}

/** The marker first: from then on no copy is served, whatever is left of it. */
async function eraseShare(env, id, owner) {
  await markShare(env, id, "deleted", owner);
  await dropObjects(env.ROOM_SCENES, [`share/${id}`]);
  // Shares from before the R2 bucket. KV may go on serving a deleted value
  // for a minute; the marker is why nobody sees it.
  await persist(() => env.SCENES.delete(id));
}

export async function deleteShare(env, id, key, json) {
  if (!env.ROOM_SCENES) return json({ error: "deletion is not configured" }, 501);
  const { gone, exists, owner } = await findShare(env, id);
  if (!exists && !gone) return json({ error: "not found" }, 404);
  if (!(await isOwner(owner, key))) return json({ error: owner ? "not the owner" : "no owner on record" }, 403);
  await eraseShare(env, id, owner);
  return json({ ok: true, erased: true });
}

/* ------------------------------------------------------------ rooms */

/**
 * Everything of a room outside its Durable Object: the saved scene, the
 * recovery history, the copy from before the R2 bucket, and join codes, which
 * hold the room's key. Only Room calls this, after refusing further saves.
 */
export async function eraseRoom(env, id) {
  if (env.ROOM_SCENES) {
    await dropObjects(env.ROOM_SCENES, [`room/${id}`]);
    await dropObjects(env.ROOM_SCENES, await listAll(env.ROOM_SCENES, `history/room/${id}/`));
  }
  await persist(() => env.SCENES.delete(`room:${id}`));
  await persist(() => dropRoomCodes(env.DB, id));
}

export async function roomExists(env, id) {
  if (env.ROOM_SCENES && (await env.ROOM_SCENES.head(`room/${id}`))) return true;
  const old = await env.SCENES.get(`room:${id}`, { type: "stream" });
  if (old) await old.cancel();
  return Boolean(old);
}

/** Speaks to a room's object. These paths are not reachable from outside. */
export function askRoom(env, id, action, details = {}) {
  return env.ROOMS.get(env.ROOMS.idFromName(id)).fetch(`https://room/${action}`, {
    method: "POST",
    body: JSON.stringify({ ...details, id }),
  });
}

/* ------------------------------------------------------------ cloud canvases */

/** A canvas in an account, with every earlier copy. */
export async function eraseCanvas(env, key) {
  if (env.ROOM_SCENES) {
    await dropObjects(env.ROOM_SCENES, [key]);
    await dropObjects(env.ROOM_SCENES, await listAll(env.ROOM_SCENES, `history/${key}/`));
  }
  await persist(() => env.SCENES.delete(key));
}

/** Everything an account ever saved, including canvases deleted long ago. */
export async function eraseWorkspace(env, workspace, ids) {
  if (env.ROOM_SCENES) {
    for (const prefix of [`canvas/${workspace}/`, `history/canvas/${workspace}/`]) {
      await dropObjects(env.ROOM_SCENES, await listAll(env.ROOM_SCENES, prefix));
    }
  }
  await Promise.all(ids.map((id) => persist(() => env.SCENES.delete(`canvas/${workspace}/${id}`))));
}

/* ------------------------------------------------------------ operator */

/** Whether an erase may go ahead: held long enough, or explicitly urgent. */
export function mayErase(gone, urgent) {
  return urgent === true || (gone?.state === "held" && Date.now() - gone.at >= OBJECTION_MS);
}

/**
 * Requests that reach the operator, for drawings with no owner on record or a
 * lost owner key: { kind: "share"|"room", id, action, urgent? }
 *
 *   status   what is stored, without anything that opens it
 *   hold     the link stops working; nothing is removed
 *   release  undoes a hold
 *   erase    for good; needs a hold of 14 days, or urgent: true
 */
export async function operate(request, env, json) {
  const token = env.OPERATOR_TOKEN ?? "";
  // Off until a long enough secret is set, and then indistinguishable from absent.
  if (token.length < 32) return json({ error: "not found" }, 404);
  const given = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  if (!sameDigest(await sha256Hex(token), await sha256Hex(given))) return json({ error: "unauthorized" }, 401);
  if (!env.ROOM_SCENES || !env.ROOMS) return json({ error: "deletion is not configured" }, 501);

  const { kind, id, action, urgent } = (await request.json().catch(() => null)) ?? {};
  if (!["share", "room"].includes(kind) || typeof id !== "string" || !/^[A-Za-z0-9]{1,40}$/.test(id)) {
    return json({ error: "invalid drawing" }, 400);
  }
  if (!["status", "hold", "release", "erase"].includes(action)) return json({ error: "invalid action" }, 400);
  if (kind === "room") return askRoom(env, id, action, { urgent });

  const { gone, exists, owner, saved } = await findShare(env, id);
  if (!exists && !gone) return json({ error: "not found" }, 404);
  if (action === "status") return json({ state: gone?.state ?? "open", since: gone?.at ?? null, exists, owned: Boolean(owner), saved });
  if (gone?.state === "deleted" && action !== "erase") return json({ error: "already deleted" }, 409);
  if (action === "hold") {
    if (!gone) await markShare(env, id, "held", owner);
    return json({ ok: true, state: "held" });
  }
  if (action === "release") {
    if (gone) await env.ROOM_SCENES.delete(shareMarker(id));
    return json({ ok: true, state: "open" });
  }
  if (gone?.state !== "deleted" && !mayErase(gone, urgent)) return json({ error: "hold it for 14 days first", since: gone?.at ?? null }, 409);
  await eraseShare(env, id, owner);
  return json({ ok: true, erased: true });
}
