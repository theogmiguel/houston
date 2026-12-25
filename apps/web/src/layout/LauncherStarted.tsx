import { useEffect } from "react";

import { useStableCallback } from "../hooks/useStableCallback";

/** Mounted once a launcher's draft has been sent, to hand its tab to the chat. */
export function LauncherStarted({ onStart }: { readonly onStart: () => void }) {
  const start = useStableCallback(onStart);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- writes the sent draft's tab to the layout store after the composer has docked
  useEffect(() => start(), [start]);
  return null;
}
