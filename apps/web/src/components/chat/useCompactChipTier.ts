import { useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";

/**
 * The most steps a toolbar can give way: the pull request's label, then the branch's, then the
 * model's (on a phone, both context chips, then the effort word). Tier 0 shows every label.
 */
export const COMPACT_CHIP_MAX_TIER = 4;

/** Sub-pixel layout rounding is not overflow. */
const OVERFLOW_TOLERANCE_PX = 1;

/**
 * Picks how many of the toolbar's chips collapse to their icon, measured on the toolbar itself. The
 * tier restarts from zero when the composer's width or the toolbar's content changes, or when a
 * neighbour gives room back, and climbs before paint until nothing overflows. Chips never shrink,
 * so a label is either whole or gone.
 */
export function useCompactChipTier(
  toolbar: HTMLElement | null,
  enabled: boolean,
  width: number,
): number {
  const [revision, setRevision] = useState(0);
  const key = `${width}:${revision}`;
  const [state, setState] = useState({ key, tier: 0 });
  const tier = state.key === key ? state.tier : 0;
  // The toolbar's width at the last climb. Dropping labels never widens it, so more width than
  // this means a neighbour gave room back.
  const climbedAtRef = useRef(Infinity);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- the toolbar's children change when a branch or model is renamed, which only the DOM reports
  useLayoutEffect(() => {
    if (toolbar === null || !enabled) return;
    const observer = new MutationObserver(() => setRevision((current) => current + 1));
    observer.observe(toolbar, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [toolbar, enabled]);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- chip widths change with fonts and catalogs, which only layout reports
  useLayoutEffect(() => {
    if (toolbar === null || !enabled) return;
    const remeasure = () => {
      if (toolbar.clientWidth > climbedAtRef.current + OVERFLOW_TOLERANCE_PX) {
        climbedAtRef.current = Infinity;
        setRevision((current) => current + 1);
        return;
      }
      if (toolbar.scrollWidth <= toolbar.clientWidth + OVERFLOW_TOLERANCE_PX) return;
      climbedAtRef.current = toolbar.clientWidth;
      setState((current) => {
        const currentTier = current.key === key ? current.tier : 0;
        return currentTier >= COMPACT_CHIP_MAX_TIER ? current : { key, tier: currentTier + 1 };
      });
    };
    return observeResize([toolbar, ...Array.from(toolbar.children)], remeasure);
  }, [toolbar, enabled, key]);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- overflow is a layout measurement; the next tier is set before paint
  useLayoutEffect(() => {
    if (toolbar === null || !enabled || tier >= COMPACT_CHIP_MAX_TIER) return;
    if (toolbar.scrollWidth > toolbar.clientWidth + OVERFLOW_TOLERANCE_PX) {
      climbedAtRef.current = toolbar.clientWidth;
      // oxlint-disable-next-line react/set-state-in-effect -- overflow exists only after layout; the next tier must commit before paint
      setState({ key, tier: tier + 1 });
    }
  }, [toolbar, enabled, key, tier]);

  return enabled ? tier : 0;
}
