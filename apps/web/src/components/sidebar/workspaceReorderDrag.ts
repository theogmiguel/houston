import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { beginLift, moveLift, settleLift, workspaceHeadingFinder } from "../../threads/dragLift";
import { suppressTextSelection } from "../../lib/suppressTextSelection";

export type WorkspaceDropSide = "before" | "after";

export interface WorkspaceReorderDrag {
  readonly draggedKey: string;
  readonly targetKey: string | null;
  readonly side: WorkspaceDropSide;
}

/** Pointer travel before a press on a workspace heading becomes a drag, so a short press still toggles it. */
const DRAG_THRESHOLD_PX = 6;

/** Marks a rail group that can be reordered. */
export const WORKSPACE_REORDER_ATTRIBUTE = "data-workspace-reorder";
/** Marks a pinned rail group so a drag only targets workspaces in the same pinned/unpinned group. */
export const WORKSPACE_PINNED_ATTRIBUTE = "data-workspace-pinned";
/** Marks the gap a drag opens where the workspace will land; over it the target stays as it is. */
export const WORKSPACE_GAP_ATTRIBUTE = "data-workspace-gap";

/** Horizontal slack outside the rail column where a drop still snaps to the nearest workspace. */
const RAIL_HORIZONTAL_SLACK_PX = 32;

function sectionPinned(section: HTMLElement): boolean {
  return section.hasAttribute(WORKSPACE_PINNED_ATTRIBUTE);
}

function targetUnderPointer(
  x: number,
  y: number,
  draggedKey: string,
  draggedPinned: boolean,
): { key: string; side: WorkspaceDropSide } | "gap" | null {
  for (const element of document.elementsFromPoint(x, y)) {
    if (element.closest(`[${WORKSPACE_GAP_ATTRIBUTE}]`) !== null) return "gap";
    const section = element.closest<HTMLElement>(`[${WORKSPACE_REORDER_ATTRIBUTE}]`);
    if (section === null) continue;
    const key = section.dataset.workspaceKey;
    if (key === undefined || key === draggedKey) return null;
    if (sectionPinned(section) !== draggedPinned) continue;
    const rect = section.getBoundingClientRect();
    return { key, side: y < rect.top + rect.height / 2 ? "before" : "after" };
  }

  // Between sections (1px gap) or above/below the list inside the rail column: snap to the nearest
  // eligible section so dropping at the top or bottom of the list still lands instead of cancelling.
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>(`[${WORKSPACE_REORDER_ATTRIBUTE}]`),
  )
    .map((section) => ({
      key: section.dataset.workspaceKey,
      pinned: sectionPinned(section),
      rect: section.getBoundingClientRect(),
    }))
    .filter(
      (entry): entry is { key: string; pinned: boolean; rect: DOMRect } =>
        entry.key !== undefined &&
        entry.key !== draggedKey &&
        entry.pinned === draggedPinned &&
        entry.rect.height > 0,
    );
  if (candidates.length === 0) return null;

  const left = Math.min(...candidates.map((entry) => entry.rect.left));
  const right = Math.max(...candidates.map((entry) => entry.rect.right));
  if (x < left - RAIL_HORIZONTAL_SLACK_PX || x > right + RAIL_HORIZONTAL_SLACK_PX) return null;

  const first = candidates[0]!;
  if (y <= first.rect.top + first.rect.height / 2) return { key: first.key, side: "before" };
  const last = candidates.at(-1)!;
  if (y >= last.rect.top + last.rect.height / 2) return { key: last.key, side: "after" };

  let nearest = first;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const entry of candidates) {
    const center = entry.rect.top + entry.rect.height / 2;
    const distance = Math.abs(y - center);
    if (distance < bestDistance) {
      bestDistance = distance;
      nearest = entry;
    }
  }
  const center = nearest.rect.top + nearest.rect.height / 2;
  return { key: nearest.key, side: y < center ? "before" : "after" };
}

/**
 * Pointer-driven reordering of the rail's workspace groups. A press that moves
 * past the threshold becomes a drag; the drop calls `onDrop` with the section
 * under the pointer and which half of it the pointer is in.
 */
export function useWorkspaceReorderDrag(
  onDrop: (draggedKey: string, targetKey: string, side: WorkspaceDropSide) => void,
): {
  drag: WorkspaceReorderDrag | null;
  begin: (event: ReactPointerEvent<HTMLElement>, workspaceKey: string) => void;
} {
  const [drag, setDrag] = useState<WorkspaceReorderDrag | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const stableDrop = useStableCallback(onDrop);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- cancels a gesture in flight when the rail unmounts
  useEffect(() => () => stopRef.current?.(), []);

  const begin = (event: ReactPointerEvent<HTMLElement>, workspaceKey: string) => {
    if (event.button !== 0 || event.pointerType === "touch" || stopRef.current !== null) return;
    const { pointerId, clientX: startX, clientY: startY } = event;
    const originSection = event.currentTarget.closest<HTMLElement>(
      `[${WORKSPACE_REORDER_ATTRIBUTE}]`,
    );
    const draggedPinned = originSection !== null && sectionPinned(originSection);
    let dragging = false;
    let published = false;
    let current: WorkspaceReorderDrag = {
      draggedKey: workspaceKey,
      targetKey: null,
      side: "before",
    };
    let releaseSelection: (() => void) | null = null;

    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      if (!dragging) {
        if (
          Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < DRAG_THRESHOLD_PX
        ) {
          return;
        }
        dragging = true;
        releaseSelection = suppressTextSelection(document.documentElement);
        beginLift(workspaceHeadingFinder(workspaceKey), { x: startX, y: startY });
      }
      moveEvent.preventDefault();
      moveLift({ x: moveEvent.clientX, y: moveEvent.clientY });
      const hit = targetUnderPointer(
        moveEvent.clientX,
        moveEvent.clientY,
        workspaceKey,
        draggedPinned,
      );
      if (hit === "gap" && published) return;
      const found = hit === "gap" ? null : hit;
      const next: WorkspaceReorderDrag = {
        draggedKey: workspaceKey,
        targetKey: found?.key ?? null,
        side: found?.side ?? "before",
      };
      if (published && next.targetKey === current.targetKey && next.side === current.side) return;
      published = true;
      current = next;
      setDrag(next);
    };

    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", cancel);
      stopRef.current = null;
      releaseSelection?.();
      setDrag(null);
      if (!dragging) return;
      const swallow = (clickEvent: MouseEvent) => {
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      if (commit && current.targetKey !== null) {
        stableDrop(workspaceKey, current.targetKey, current.side);
      }
      // The heading lands where its workspace is now: the new place after a drop, the old after a cancel.
      settleLift(workspaceHeadingFinder(workspaceKey), "land");
    };
    const up = (upEvent: PointerEvent) => {
      if (upEvent.pointerId === pointerId) finish(true);
    };
    const cancel = () => finish(false);
    const key = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape") return;
      if (dragging) {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
      }
      finish(false);
    };

    stopRef.current = () => finish(false);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", cancel);
  };

  return { drag, begin };
}
