import { lazy, Suspense } from "react";

import { useThreadSwitcherStore } from "./threadSwitcher";

// The panel loads on the first Ctrl+Tab, so a cold start that never switches skips it.
const ThreadSwitcherPanel = lazy(() =>
  import("./ThreadSwitcherOverlay").then((module) => ({ default: module.ThreadSwitcherPanel })),
);

/** The recent-threads switcher while it is open. */
export function ThreadSwitcherGate() {
  const state = useThreadSwitcherStore();
  if (!state.open) return null;
  return (
    <Suspense fallback={null}>
      <ThreadSwitcherPanel entries={state.entries} index={state.index} />
    </Suspense>
  );
}
