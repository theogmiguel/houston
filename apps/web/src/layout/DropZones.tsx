import { AppWindowIcon, Columns2Icon, FileIcon, Layers2Icon, Rows2Icon } from "lucide-react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import {
  LayoutDragGhost,
  LayoutDragOverlay,
  LayoutDropInsertMark,
  LayoutDropPill,
  LayoutDropZoneBox,
  LayoutPassiveLayer,
} from "../components/ui/layout-pane";
import {
  dragSourceTabIds,
  LAYOUT_DROP_CHROME_HEIGHT,
  layoutDropLabel,
  useLayoutDragState,
  type LayoutDragRect,
  type LayoutDragState,
  type LayoutDropTarget,
} from "./layoutDrag";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { findLayoutTab, type LayoutTab, type LayoutTabContent } from "./layoutModel";
import { useLayoutStore } from "./layoutStore";
import type { LayoutTabLabel } from "./PaneTabBar";

/** Drop zones sit 8px inside the pane, 7.5px each side of its middle. */
const ZONE_INSET = 8;
type Box = { left: number; top: number; width: number; height: number };

function box(rect: LayoutDragRect): Box {
  return {
    left: rect.left,
    top: rect.top,
    width: Math.max(0, rect.right - rect.left),
    height: Math.max(0, rect.bottom - rect.top),
  };
}

/** The part of the window a drop fills, previewed as the highlighted zone. */
export function dropTargetZone(state: LayoutDragState, target: LayoutDropTarget): Box | null {
  const { strip } = state;
  if (target.kind === "extend") {
    const width = strip.right - strip.left;
    const height = strip.bottom - strip.top;
    if (target.edge === "left") return box({ ...strip, right: strip.left + width / 3 });
    if (target.edge === "right") return box({ ...strip, left: strip.right - width / 3 });
    return box({ ...strip, top: strip.bottom - height / 3 });
  }
  const pane = state.panes.find((candidate) => candidate.paneId === target.paneId);
  if (!pane) return null;
  const { rect } = pane;
  if (target.kind === "into") {
    return box({
      left: rect.left + ZONE_INSET / 2,
      top: rect.top + ZONE_INSET / 2,
      right: rect.right - ZONE_INSET / 2,
      bottom: rect.top + LAYOUT_DROP_CHROME_HEIGHT - ZONE_INSET / 2,
    });
  }
  const body = {
    left: rect.left + ZONE_INSET,
    top: rect.top + LAYOUT_DROP_CHROME_HEIGHT,
    right: rect.right - ZONE_INSET,
    bottom: rect.bottom - ZONE_INSET,
  };
  const midX = (rect.left + rect.right) / 2;
  const midY = (body.top + body.bottom) / 2;
  const half = ZONE_INSET - 0.5;
  switch (target.side) {
    case "left":
      return box({ ...body, right: midX - half });
    case "right":
      return box({ ...body, left: midX + half });
    case "up":
      return box({ ...body, bottom: midY - half });
    case "down":
      return box({ ...body, top: midY + half });
  }
}

/** Where a tab dropped on a tab bar lands: the gap before the tab at the target's index. */
export function dropInsertMark(
  state: LayoutDragState,
  target: LayoutDropTarget,
): { left: number; top: number; height: number } | null {
  if (target.kind !== "into" || target.index === undefined) return null;
  const pane = state.panes.find((candidate) => candidate.paneId === target.paneId);
  const draggedTabIds = new Set(state.source.kind === "tab" ? dragSourceTabIds(state.source) : []);
  const tabs = pane?.tabs?.filter((tab) => !draggedTabIds.has(tab.id)) ?? [];
  const last = tabs.at(-1);
  if (last === undefined) return null;
  const next = tabs[target.index];
  return {
    left: next === undefined ? last.rect.right : next.rect.left,
    top: last.rect.top,
    height: last.rect.bottom - last.rect.top,
  };
}

function PillIcon({ target }: { target: LayoutDropTarget }) {
  const className = "size-3.25 shrink-0";
  if (target.kind === "into") return <AppWindowIcon aria-hidden className={className} />;
  if (target.kind === "extend" && target.edge === "bottom") {
    return <Layers2Icon aria-hidden className={className} />;
  }
  if (target.kind === "side" && (target.side === "up" || target.side === "down")) {
    return <Rows2Icon aria-hidden className={className} />;
  }
  return <Columns2Icon aria-hidden className={className} />;
}

function DraggedTab({
  tab,
  point,
  tabLabel,
  title,
  icon,
}: {
  tab: LayoutTab;
  point: { x: number; y: number };
  tabLabel: (tab: LayoutTab) => LayoutTabLabel;
  title?: string | undefined;
  icon?: ReactNode;
}) {
  const label = tabLabel(tab);
  return (
    <LayoutDragGhost point={point}>
      {icon ?? label.icon}
      <span className="min-w-0 truncate">{title ?? label.title}</span>
    </LayoutDragGhost>
  );
}

function surfaceDragIcon(content: LayoutTabContent): ReactNode | null {
  if (content.kind !== "surface") return null;
  if (content.surfaceId.startsWith("pull-request:")) {
    return <PullRequestGlyph.pullRequest aria-hidden className="size-3.5 shrink-0" />;
  }
  if (content.surfaceId.startsWith("file:")) {
    return <FileIcon aria-hidden className="size-3.5 shrink-0" />;
  }
  return null;
}

/**
 * The overlay of a layout drag: the tinted area the drop fills with its name, or the mark between
 * two tabs, and the dragged tab's chip beside the pointer. A window overlay keeps webviews
 * and iframes from swallowing the drag.
 */
export function LayoutDropZones({ tabLabel }: { tabLabel: (tab: LayoutTab) => LayoutTabLabel }) {
  const state = useLayoutDragState();
  const draggedTabId = state?.source.kind === "tab" ? state.source.tabId : null;
  const draggedContent = state?.source.kind === "content" ? state.source.content : null;
  const draggedTab = useLayoutStore((store) =>
    draggedTabId === null
      ? null
      : (findLayoutTab(store.layout, (tab) => tab.id === draggedTabId)?.tab ?? null),
  );
  const draggedSurface =
    state?.source.kind === "surface"
      ? {
          id: "dragged",
          content: {
            kind: "surface",
            threadRef: state.source.threadRef,
            surfaceId: state.source.surfaceId,
          } as const,
          title: state.source.title,
        }
      : null;
  // Content with no tab yet is labelled as the tab it would open.
  const dragged =
    draggedTab ?? (draggedContent && { id: "dragged", content: draggedContent }) ?? draggedSurface;
  if (!state) return null;
  const insert = state.target ? dropInsertMark(state, state.target) : null;
  // Between two tabs the mark alone says where; any other drop shows the area it fills.
  const zone = state.target && insert === null ? dropTargetZone(state, state.target) : null;
  return createPortal(
    <LayoutDragOverlay>
      <LayoutPassiveLayer>
        {zone ? <LayoutDropZoneBox style={zone} /> : null}
        {insert ? <LayoutDropInsertMark style={insert} /> : null}
        {zone && state.target ? (
          <LayoutDropPill
            style={{ left: zone.left + zone.width / 2, top: zone.top + zone.height / 2 }}
          >
            <PillIcon target={state.target} />
            {layoutDropLabel(state.target)}
          </LayoutDropPill>
        ) : null}
        {dragged ? (
          <DraggedTab
            tab={dragged}
            point={state.point}
            tabLabel={tabLabel}
            {...("title" in dragged ? { title: dragged.title } : {})}
            {...(draggedSurface === dragged
              ? { icon: surfaceDragIcon(draggedSurface.content) ?? undefined }
              : {})}
          />
        ) : null}
      </LayoutPassiveLayer>
    </LayoutDragOverlay>,
    document.body,
  );
}
