import { useLayoutEffect, useState } from "react";

import { observeResize } from "~/lib/observeResize";

/**
 * The most steps a toolbar can give way: the pull request's label, then the branch's, then the
 * model's (on a phone, both context chips, then the effort word). Tier 0 shows every label.
 */
export const COMPACT_CHIP_MAX_TIER = 4;

/** Sub-pixel layout rounding is not overflow. */
const OVERFLOW_TOLERANCE_PX = 1;

/**
 * Picks how many of the compact toolbar's chips collapse to their icon, measured on the toolbar
 * itself so the answer follows its width, not the window's. The tier starts from zero whenever
 * the toolbar's width or content changes and climbs, before paint, until nothing overflows;
 * chips never shrink, so a label is either whole or gone.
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
    // Chips can grow without a DOM change; a resize only ever adds a tier, never resets one, so a
    // tier step cannot re-trigger itself.
    const climbIfOverflowing = () => {
      if (toolbar.scrollWidth <= toolbar.clientWidth + OVERFLOW_TOLERANCE_PX) return;
      setState((current) => {
        const currentTier = current.key === key ? current.tier : 0;
        return currentTier >= COMPACT_CHIP_MAX_TIER ? current : { key, tier: currentTier + 1 };
      });
    };
    return observeResize([toolbar, ...Array.from(toolbar.children)], climbIfOverflowing);
  }, [toolbar, enabled, key]);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- overflow is a layout measurement; the next tier is set before paint
  useLayoutEffect(() => {
    if (toolbar === null || !enabled || tier >= COMPACT_CHIP_MAX_TIER) return;
    if (toolbar.scrollWidth > toolbar.clientWidth + OVERFLOW_TOLERANCE_PX) {
      // oxlint-disable-next-line react/set-state-in-effect -- overflow exists only after layout; the next tier must commit before paint
      setState({ key, tier: tier + 1 });
    }
  }, [toolbar, enabled, key, tier]);

  return enabled ? tier : 0;
}
