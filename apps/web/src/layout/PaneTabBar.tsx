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
import { useSidewaysListFlip } from "../motion/listFlip";
import { isSliding, restingRect } from "../motion/slide";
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
  /** The tab bar's mark where it differs from `icon`; null draws the title alone. */
  barIcon?: ReactNode;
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
 * A tab's narrowest width (`min-w-28`) and the gap between tabs (`gap-0.5`). Narrower than this a
 * title keeps a couple of letters beside its state icon; past it the strip scrolls instead.
 */
const MIN_TAB_WIDTH_PX = 112;
const TAB_GAP_PX = 2;
/** Room the strip leaves for the add button and the icon-only facts and details toggle. */
const BAR_END_RESERVE = "11rem";

/** The width of the strip's edge fades, in px; the active tab is revealed clear of them. */
const TAB_STRIP_FADE_PX = 28;

/** `scrollWidth` as it will be once the tabs rest: a slide in flight can reach past the end. */
function tabStripContentWidth(strip: HTMLElement): number {
  const slots = [...strip.querySelectorAll<HTMLElement>("[data-layout-tab-key]")];
  if (!slots.some(isSliding)) return strip.scrollWidth;
  const last = slots.at(-1)!;
  const end = last.offsetLeft + last.offsetWidth - slots[0]!.offsetLeft;
  return Math.max(strip.clientWidth, end + Number.parseFloat(getComputedStyle(strip).paddingRight));
}

/** Marks which strip edges have tabs hidden beyond them, so only those edges fade. */
function syncTabStripEdges(strip: HTMLElement, overflowing: boolean): void {
  const atStart = strip.scrollLeft <= 1;
  const atEnd = strip.scrollLeft + strip.clientWidth >= tabStripContentWidth(strip) - 1;
  const fade =
    !overflowing || (atStart && atEnd) ? null : atStart ? "end" : atEnd ? "start" : "both";
  if (fade === null) delete strip.dataset.overflow;
  else strip.dataset.overflow = fade;
}

/**
 * Keep overflow reachable by wheel and touch, and reveal the active tab without moving its pane.
 * `onOverflow` reports whether the tabs are wider than the strip.
 */
function useTabStripBehavior(
  activeTabId: string | null,
  focused: boolean,
  onOverflow: (overflowing: boolean) => void,
) {
  const stripRef = useRef<HTMLDivElement>(null);
  // What the last reveal looked at. The effect below runs on every render, and a render caused by
  // another tab's title or status must not pull the strip back from where the user scrolled it.
  // `visible` is whether the active tab was clear of the fades when the strip last moved or was
  // revealed: a tab that was in view and is pushed out by a change before it is brought back.
  const revealedRef = useRef<{
    tabId: string | null;
    focused: boolean;
    strip: number;
    tab: number;
    visible: boolean;
  } | null>(null);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- Own the tab scroller's wheel routing and reveal its active tab after the bar resizes.
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const tab = [...strip.querySelectorAll<HTMLElement>("[data-layout-pane-tab]")].find(
      (candidate) => candidate.dataset.layoutPaneTab === activeTabId,
    );
    // Resting tabs give up width before the facts beside them do: the strip holds at the width
    // its tabs need when all of them are at their narrowest. Set here and not from the resize
    // observer, which would be resizing what it watches.
    const slots = [...strip.querySelectorAll<HTMLElement>("[data-layout-tab-slot]")];
    const floor = slots.reduce(
      (sum, slot) =>
        sum +
        (slot.querySelector("[data-active]") ? slot.offsetWidth : MIN_TAB_WIDTH_PX) +
        TAB_GAP_PX,
      -TAB_GAP_PX,
    );
    strip.style.minWidth = `min(${Math.max(0, floor)}px, calc(100% - ${BAR_END_RESERVE}))`;
    const activeClear = () => {
      if (!tab) return false;
      const bounds = restingRect(strip);
      const rect = restingRect(tab);
      // Only an edge that hides tabs fades, so only there is the tab asked to stay clear of it.
      const atStart = strip.scrollLeft <= 1;
      const atEnd = strip.scrollLeft + strip.clientWidth >= tabStripContentWidth(strip) - 1;
      const left = bounds.left + (atStart ? 0 : TAB_STRIP_FADE_PX);
      const right = bounds.right - (atEnd ? 0 : TAB_STRIP_FADE_PX);
      // A tab wider than the space between the fades cannot clear both; its start must be clear.
      if (rect.width > bounds.width - 2 * TAB_STRIP_FADE_PX)
        return rect.left >= left - 1 && rect.left <= bounds.left + TAB_STRIP_FADE_PX + 1;
      return rect.left >= left - 1 && rect.right <= right + 1;
    };
    const syncEdges = () => {
      syncTabStripEdges(strip, tabStripContentWidth(strip) > strip.clientWidth + 1);
      if (revealedRef.current) revealedRef.current.visible = activeClear();
    };
    const reveal = () => {
      const contentWidth = tabStripContentWidth(strip);
      const overflowing = contentWidth > strip.clientWidth + 1;
      // An overflowing strip has to scroll, which the slide's open overflow would prevent.
      if (overflowing) delete strip.dataset.sliding;
      onOverflow(overflowing);
      const seen = {
        tabId: activeTabId,
        focused,
        strip: strip.clientWidth,
        tab: tab?.offsetWidth ?? 0,
        visible: false,
      };
      const last = revealedRef.current;
      const changed =
        last === null ||
        last.tabId !== seen.tabId ||
        // A pane that regains focus, as when its thread is opened again, shows its active tab.
        (seen.focused && !last.focused) ||
        last.strip !== seen.strip ||
        last.tab !== seen.tab ||
        (last.visible && !activeClear());
      revealedRef.current = seen;
      if (overflowing && tab && changed) {
        const bounds = restingRect(strip);
        const rect = restingRect(tab);
        const innerLeft = bounds.left + TAB_STRIP_FADE_PX;
        const innerRight = bounds.right - TAB_STRIP_FADE_PX;
        // A tab wider than the space between the fades cannot clear both; it keeps its start
        // clear, so repeated reveals settle instead of alternating between the two edges.
        if (rect.left < innerLeft || rect.width > innerRight - innerLeft)
          strip.scrollLeft -= innerLeft - rect.left;
        else if (rect.right > innerRight) strip.scrollLeft += rect.right - innerRight;
        // Not past where the resting tabs end, which a slide in flight reaches beyond.
        if (strip.scrollLeft > contentWidth - strip.clientWidth)
          strip.scrollLeft = contentWidth - strip.clientWidth;
      }
      syncTabStripEdges(strip, overflowing);
      seen.visible = activeClear();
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
      syncEdges();
    };
    setWheelScroller(strip, () => strip.scrollWidth > strip.clientWidth);
    strip.addEventListener("wheel", wheel, { passive: false });
    strip.addEventListener("scroll", syncEdges, { passive: true });
    const stop = observeResize(tab ? [strip, tab] : [strip], reveal);
    reveal();
    return () => {
      stop();
      setWheelScroller(strip, null);
      strip.removeEventListener("wheel", wheel);
      strip.removeEventListener("scroll", syncEdges);
    };
  });
  return stripRef;
}

/**
 * One tab of a pane. Click shows it, Cmd/Ctrl-click toggles it in a selection, Shift-click selects
 * a range, double-click keeps a ghost and renames a chat in place, middle click or close closes it,
 * right click asks for its menu, and dragging moves or splits it. Close and drag act on the whole
 * selection when the tab is part of one.
 */
export const LayoutPaneTab = memo(function LayoutPaneTab({
  tab,
  label,
  active,
  onContextMenu,
}: {
  tab: LayoutTab;
  label: LayoutTabLabel;
  active: boolean;
  onContextMenu: ((tab: LayoutTab, position: { x: number; y: number }) => void) | undefined;
}) {
  const selected = useIsLayoutTabSelected(tab.id);
  const renaming = useLayoutTabRenameStore((state) => state.tabId === tab.id);
  const mark = label.barIcon === undefined ? label.icon : label.barIcon;
  const icon = mark ? <LayoutTabIcon>{mark}</LayoutTabIcon> : null;
  if (renaming) {
    return (
      <LayoutTabSlot active={active} data-layout-tab-key={tab.id}>
        <LayoutTabShell
          editing
          active={active}
          ghost={false}
          data-layout-pane-tab={tab.id}
          role="tab"
          aria-selected={active}
        >
          {icon}
          <LayoutTabRenameInput tab={tab} title={label.title} />
        </LayoutTabShell>
        <LayoutTabClose
          tabId={tab.id}
          active={active}
          label={`Close ${label.title}`}
          onClick={() => closeLayoutTabOrSelectionByUser(tab.id)}
        />
      </LayoutTabSlot>
    );
  }
  return (
    <LayoutTabSlot active={active} data-layout-tab-key={tab.id}>
      <Tooltip>
        <TooltipTrigger
          render={
            <LayoutTabShell
              active={active}
              ghost={isLayoutGhostTab(tab)}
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
          {icon}
          <LayoutTabTitle fades={!active}>{label.title}</LayoutTabTitle>
        </TooltipTrigger>
        <LayoutTabTooltip>{label.tooltip ?? label.title}</LayoutTabTooltip>
      </Tooltip>
      <LayoutTabClose
        tabId={tab.id}
        active={active}
        label={`Close ${label.title}`}
        onClick={() => closeLayoutTabOrSelectionByUser(tab.id)}
      />
    </LayoutTabSlot>
  );
});

/** Past this many tabs the bar's facts drop their text, so titles keep the room. */
const FULL_FACTS_MAX_TABS = 5;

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
  const { leadingEdge, trailingEdge, split, focused } = useLayoutPane();
  const [overflowing, setOverflowing] = useState(false);
  const stripRef = useTabStripBehavior(activeTabId, focused, setOverflowing);
  const barRef = useRef<HTMLDivElement | null>(null);
  useSidewaysListFlip(barRef, "data-layout-tab-key", stripRef);
  const chrome = placement === "window" ? layoutChromeInsets({ leadingEdge, trailingEdge }) : null;
  const registerSlot = (element: HTMLElement | null) => registerPaneBarSlot(paneId, element);
  const leadingPad = leadingInset;
  const trailingPad = trailingInset ?? chrome?.trailing;
  return (
    <LayoutTabBar
      ref={barRef}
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
        {tabs.map((tab) => (
          <LayoutPaneTab
            key={tab.id}
            tab={tab}
            label={tabLabel(tab)}
            active={tab.id === activeTabId}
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
      <LayoutTabBarActions
        ref={registerSlot}
        data-compact-facts={split || tabs.length > FULL_FACTS_MAX_TABS ? "" : undefined}
      />
      {trailing}
    </LayoutTabBar>
  );
}
