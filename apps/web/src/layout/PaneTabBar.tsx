import { memo, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import {
  LayoutTabAdd,
  LayoutTabBarActions,
  LayoutTabBar,
  LayoutTabClose,
  LayoutTabIcon,
  LayoutTabShell,
  LayoutTabSlot,
  LayoutTabStrip,
  LayoutTabTitle,
  LayoutTabTooltip,
  type LayoutBarPlacement,
} from "../components/ui/layout-pane";
import { Tooltip, TooltipTrigger } from "../components/ui/tooltip";
import { observeResize } from "../lib/observeResize";
import { setWheelScroller, wheelDeltaPx } from "../motion/wheelGesture";
import { layoutChromeInsets } from "./layoutChrome";
import { closeLayoutTabOrSelectionByUser, createLayoutNewTabContent } from "./layoutActions";
import { isLayoutGhostTab, type LayoutTab } from "./layoutModel";
import { LayoutTabRenameInput } from "./LayoutTabRenameInput";
import {
  renamableTabThread,
  startLayoutTabRename,
  useLayoutTabRenameStore,
} from "./layoutTabRename";
import { useLayoutPane } from "./layoutPaneContext";
import { useLayoutStore } from "./layoutStore";
import { beginLayoutContentDrag, beginLayoutTabDrag } from "./layoutTabDrag";
import { registerPaneBarSlot } from "./paneBarSlots";
import {
  clearPaneTabSelection,
  handlePaneTabClick,
  hasPaneTabSelection,
  isTabToggleModifier,
  useIsLayoutTabSelected,
} from "./paneTabSelection";

export interface LayoutTabLabel {
  icon?: ReactNode;
  title: string;
  /** Longer text for the hover label; the title when absent. */
  tooltip?: string;
}

/** A middle click closes a tab, as in browsers and editors. */
export function closeLayoutTabOnMiddleClick(
  event: { button: number; preventDefault: () => void },
  tabId: string,
): void {
  if (event.button !== 1) return;
  event.preventDefault();
  closeLayoutTabOrSelectionByUser(tabId);
}

/**
 * Keep overflow reachable by wheel and touch, and reveal the active tab without moving its pane.
 * `onOverflow` reports whether the tabs are wider than the strip.
 */
function useTabStripBehavior(
  activeTabId: string | null,
  onOverflow: (overflowing: boolean) => void,
) {
  const stripRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- Own the tab scroller's wheel routing and reveal its active tab after the bar resizes.
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const tab = [...strip.querySelectorAll<HTMLElement>("[data-layout-pane-tab]")].find(
      (candidate) => candidate.dataset.layoutPaneTab === activeTabId,
    );
    const reveal = () => {
      onOverflow(strip.scrollWidth > strip.clientWidth + 1);
      if (!tab) return;
      const bounds = strip.getBoundingClientRect();
      const rect = tab.getBoundingClientRect();
      if (rect.left < bounds.left) strip.scrollLeft -= bounds.left - rect.left;
      else if (rect.right > bounds.right) strip.scrollLeft += rect.right - bounds.right;
    };
    const wheel = (event: WheelEvent) => {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY) ||
        strip.scrollWidth <= strip.clientWidth
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      strip.scrollLeft += wheelDeltaPx(event.deltaY, event);
    };
    setWheelScroller(strip, () => strip.scrollWidth > strip.clientWidth);
    strip.addEventListener("wheel", wheel, { passive: false });
    const stop = observeResize(tab ? [strip, tab] : [strip], reveal);
    reveal();
    return () => {
      stop();
      setWheelScroller(strip, null);
      strip.removeEventListener("wheel", wheel);
    };
  });
  return stripRef;
}

/**
 * One tab of a pane. Click shows it, Cmd/Ctrl-click adds it to or drops it from a selection and
 * Shift-click selects the range from the active tab, double-click keeps a ghost and, on a thread's
 * chat, edits its title in place, middle click or its close button closes it (the whole selection
 * when it is part of one), right click asks for its menu without showing it, and dragging moves or
 * splits it (the whole selection likewise).
 */
export const LayoutPaneTab = memo(function LayoutPaneTab({
  tab,
  label,
  active,
  first,
  onContextMenu,
}: {
  tab: LayoutTab;
  label: LayoutTabLabel;
  active: boolean;
  first: boolean;
  onContextMenu: ((tab: LayoutTab, position: { x: number; y: number }) => void) | undefined;
}) {
  const selected = useIsLayoutTabSelected(tab.id);
  const renaming = useLayoutTabRenameStore((state) => state.tabId === tab.id);
  if (renaming) {
    return (
      <LayoutTabSlot>
        <LayoutTabShell
          editing
          active={active}
          ghost={false}
          first={first}
          data-layout-pane-tab={tab.id}
          role="tab"
          aria-selected={active}
        >
          <LayoutTabIcon>{label.icon}</LayoutTabIcon>
          <LayoutTabRenameInput tab={tab} title={label.title} />
        </LayoutTabShell>
        <LayoutTabClose
          tabId={tab.id}
          label={`Close ${label.title}`}
          onClick={() => closeLayoutTabByUser(tab.id)}
        />
      </LayoutTabSlot>
    );
  }
  return (
    <LayoutTabSlot>
      <Tooltip>
        <TooltipTrigger
          render={
            <LayoutTabShell
              active={active}
              ghost={isLayoutGhostTab(tab)}
              first={first}
              selected={selected}
              data-layout-pane-tab={tab.id}
              role="tab"
              aria-selected={active}
              aria-pressed={selected}
              onClick={(event) => {
                if (handlePaneTabClick(event, tab.id, { active })) return;
                useLayoutStore.getState().focusTab(tab.id);
              }}
              onDoubleClick={(event) => {
                if (event.shiftKey || isTabToggleModifier(event)) return;
                useLayoutStore.getState().keepTab(tab.id);
                if (renamableTabThread(tab) !== null) startLayoutTabRename(tab.id);
              }}
              onAuxClick={(event) => closeLayoutTabOnMiddleClick(event, tab.id)}
              onPointerDown={(event) => beginLayoutTabDrag(event, tab.id)}
              onMouseDown={(event) => {
                // Keep the browser's middle-click autoscroll from starting.
                if (event.button === 1) event.preventDefault();
              }}
              onContextMenu={(event) => {
                if (!onContextMenu) return;
                event.preventDefault();
                event.stopPropagation();
                onContextMenu(tab, { x: event.clientX, y: event.clientY });
              }}
            />
          }
        >
          <LayoutTabIcon>{label.icon}</LayoutTabIcon>
          <LayoutTabTitle>{label.title}</LayoutTabTitle>
        </TooltipTrigger>
        <LayoutTabTooltip>{label.tooltip ?? label.title}</LayoutTabTooltip>
      </Tooltip>
      <LayoutTabClose
        tabId={tab.id}
        label={`Close ${label.title}`}
        onClick={() => closeLayoutTabOrSelectionByUser(tab.id)}
      />
    </LayoutTabSlot>
  );
});

/**
 * A pane's tabs and its `+` button. In a `window` placement the bar is the window chrome row
 * above the pane's surface, with `leading` and `trailing` for the window's own controls; in a
 * `pane` placement it is the pane's head.
 */
export function LayoutPaneTabBar({
  paneId,
  tabs,
  activeTabId,
  placement,
  tabLabel,
  onAdd,
  onTabContextMenu,
  leading,
  trailing,
  leadingInset,
  trailingInset,
}: {
  paneId: string;
  tabs: readonly LayoutTab[];
  activeTabId: string | null;
  placement: LayoutBarPlacement;
  tabLabel: (tab: LayoutTab) => LayoutTabLabel;
  /** Shows the `+` button and runs with the pane's id when it is pressed. */
  onAdd?: (paneId: string) => void;
  onTabContextMenu?: (tab: LayoutTab, position: { x: number; y: number }) => void;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** CSS lengths clear of native window chrome; derived from the pane's edges when absent. */
  leadingInset?: string;
  trailingInset?: string;
}) {
  const { leadingEdge, trailingEdge } = useLayoutPane();
  const [overflowing, setOverflowing] = useState(false);
  const stripRef = useTabStripBehavior(activeTabId, setOverflowing);
  const chrome = placement === "window" ? layoutChromeInsets({ leadingEdge, trailingEdge }) : null;
  const registerSlot = (element: HTMLElement | null) => registerPaneBarSlot(paneId, element);
  const leadingPad = leadingInset;
  const trailingPad = trailingInset ?? chrome?.trailing;
  return (
    <LayoutTabBar
      placement={placement}
      leadingInset={leadingPad}
      {...(leadingInset === undefined && chrome?.leadingClassName
        ? { className: chrome.leadingClassName }
        : {})}
      trailingInset={trailingPad}
      data-layout-bar-pane={paneId}
    >
      {leading}
      <LayoutTabStrip
        ref={stripRef}
        role="tablist"
        overflowing={overflowing}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented || !hasPaneTabSelection()) return;
          event.preventDefault();
          event.stopPropagation();
          clearPaneTabSelection();
        }}
      >
        {tabs.map((tab, index) => (
          <LayoutPaneTab
            key={tab.id}
            tab={tab}
            label={tabLabel(tab)}
            active={tab.id === activeTabId}
            first={index === 0}
            onContextMenu={onTabContextMenu}
          />
        ))}
      </LayoutTabStrip>
      {onAdd ? (
        <LayoutTabAdd
          label="New tab"
          onClick={() => onAdd(paneId)}
          onPointerDown={(event) =>
            beginLayoutContentDrag(event, {
              kind: "content",
              content: createLayoutNewTabContent(paneId),
            })
          }
        />
      ) : null}
      <LayoutTabBarActions ref={registerSlot} />
      {trailing}
    </LayoutTabBar>
  );
}
