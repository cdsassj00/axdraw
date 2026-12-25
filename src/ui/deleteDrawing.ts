/**
 * Asking before a drawing is deleted from the server: from the share window,
 * and from a delete link (#delete=…) that came with a drawing made by an AI
 * assistant. Opening such a link never deletes anything by itself.
 */

import type { App } from "../app";
import { t } from "../i18n";
import { DELETE_HASH, deleteDrawing, type DrawingKind } from "../scene/ownership";
import { openConfirmDialog } from "./dialogs";

const WARNING: Record<DrawingKind, string> = {
  room: "The room's drawing, its recovery history and its join codes are erased from the server, and everyone in it is disconnected. This cannot be undone. Copies people already have in their own canvases or files are not affected.",
  share: "The link stops working and the drawing is erased from the server. This cannot be undone. Copies people already opened or saved are not affected.",
};

export function confirmDeletion(app: App, kind: DrawingKind, erase: () => Promise<void>, done: () => void = () => {}): void {
  openConfirmDialog(
    t(kind === "room" ? "Delete this live room for good?" : "Delete this shared drawing for good?"),
    t(WARNING[kind]),
    t("Delete for good"),
    () =>
      void erase().then(
        () => {
          app.onMessage?.(t("Deleted from the server"));
          done();
        },
        (error) => app.onError?.(t(error instanceof Error ? error.message : "Could not delete it from the server — try again in a moment")),
      ),
  );
}

/** Handles a #delete=… address. Returns whether there was one. */
export function openDeleteLink(app: App): boolean {
  if (!location.hash.startsWith("#delete=")) return false;
  const link = DELETE_HASH.exec(location.hash);
  // The key must not stay in the address bar or the history.
  history.replaceState(null, "", location.pathname + location.search);
  if (!link) {
    app.onError?.(t("This delete link is incomplete — copy the whole link again"));
    return true;
  }
  const [, kind, id, ownerKey] = link as unknown as [string, DrawingKind, string, string];
  confirmDeletion(app, kind, async () => {
    await deleteDrawing(kind, id, ownerKey);
    if (kind === "room") app.roomGone(id, "deleted");
  });
  return true;
}
